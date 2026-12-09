import { z } from "zod";
import { verifyWebhookSignature } from "@/lib/payments/razorpay-core";
import {
  getRazorpayWebhookSecret,
  RazorpayConfigurationError,
} from "@/lib/payments/razorpay";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;
const eventSchema = z.object({
  event: z.string().min(1).max(100),
  payload: z.unknown().optional(),
}).passthrough();

const paymentPayloadSchema = z.object({
  payment: z.object({
    entity: z.object({
      id: z.string().min(1).max(100),
      order_id: z.string().min(1).max(100).nullable().optional(),
      status: z.string().min(1).max(40),
      amount: z.number().int().safe(),
      currency: z.string().length(3),
    }).passthrough(),
  }),
}).passthrough();

class WebhookBodyTooLargeError extends Error {}

async function readRawBody(request: Request) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BODY_BYTES) {
    throw new WebhookBodyTooLargeError();
  }

  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
        await reader.cancel();
        throw new WebhookBodyTooLargeError();
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

function response(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function recordFailure(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  eventType: string,
  orderId: string | null,
  paymentId: string | null,
  reason: string,
) {
  const { error } = await admin.rpc("record_razorpay_webhook_failure", {
    p_event_id: eventId,
    p_event_type: eventType,
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_error: reason,
  });
  if (error) console.error("Unable to record Razorpay webhook outcome.", error.message);
}

export async function POST(request: Request) {
  let rawBody: Buffer;
  try {
    rawBody = await readRawBody(request);
  } catch (error) {
    if (error instanceof WebhookBodyTooLargeError) {
      return response({ error: "Webhook payload is too large." }, 413);
    }
    return response({ error: "Unable to read webhook payload." }, 400);
  }

  let webhookSecret: string;
  try {
    webhookSecret = getRazorpayWebhookSecret();
  } catch (error) {
    if (error instanceof RazorpayConfigurationError) {
      return response({ error: "Webhook verification is not configured." }, 500);
    }
    throw error;
  }

  const signature = request.headers.get("x-razorpay-signature") ?? "";
  if (!verifyWebhookSignature(rawBody, signature, webhookSecret)) {
    return response({ error: "Invalid webhook signature." }, 400);
  }

  const eventId = request.headers.get("x-razorpay-event-id");
  if (!eventId || eventId.length > 255) {
    return response({ error: "A valid Razorpay event ID is required." }, 400);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody.toString("utf8"));
  } catch {
    let admin: ReturnType<typeof createAdminClient>;
    try {
      admin = createAdminClient();
    } catch {
      return response({ error: "Webhook database access is not configured." }, 500);
    }
    await recordFailure(admin, eventId, "invalid_json", null, null, "Signed webhook body was not valid JSON.");
    return response({ received: true, outcome: "invalid_json" }, 200);
  }

  const parsedEvent = eventSchema.safeParse(parsedJson);
  if (!parsedEvent.success) {
    let admin: ReturnType<typeof createAdminClient>;
    try {
      admin = createAdminClient();
    } catch {
      return response({ error: "Webhook database access is not configured." }, 500);
    }
    await recordFailure(admin, eventId, "invalid_payload", null, null, "Signed webhook payload was invalid.");
    return response({ received: true, outcome: "invalid_payload" }, 200);
  }

  const eventType = parsedEvent.data.event;
  let paymentId: string | null = null;
  let orderId: string | null = null;
  let paymentStatus: string | null = null;
  let amountSubunits: number | null = null;
  let currency: string | null = null;

  if (["payment.captured", "payment.failed", "payment.authorized"].includes(eventType)) {
    const parsedPayment = paymentPayloadSchema.safeParse(parsedEvent.data.payload);
    if (!parsedPayment.success) {
      let admin: ReturnType<typeof createAdminClient>;
      try {
        admin = createAdminClient();
      } catch {
        return response({ error: "Webhook database access is not configured." }, 500);
      }
      await recordFailure(admin, eventId, eventType, null, null, "Signed webhook payment details were invalid.");
      return response({ received: true, outcome: "invalid_payment_payload" }, 200);
    }

    const payment = parsedPayment.data.payment.entity;
    paymentId = payment.id;
    orderId = payment.order_id ?? null;
    paymentStatus = payment.status;
    amountSubunits = payment.amount;
    currency = payment.currency;
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return response({ error: "Webhook database access is not configured." }, 500);
  }

  const { data: outcome, error } = await admin.rpc("process_razorpay_webhook_event", {
    p_event_id: eventId,
    p_event_type: eventType,
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_payment_status: paymentStatus,
    p_amount_subunits: amountSubunits,
    p_currency: currency,
  });

  if (error) {
    await recordFailure(admin, eventId, eventType, orderId, paymentId, "Database processing failed.");
    console.error("Unable to process Razorpay webhook event.", {
      eventId,
      eventType,
      error: error.message,
    });
    return response({ error: "Webhook processing failed." }, 500);
  }

  return response({ received: true, outcome }, 200);
}
