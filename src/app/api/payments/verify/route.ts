import { z } from "zod";
import { getAuthorizationContext } from "@/lib/auth/authorization";
import { totalToSubunits, validatePaymentSnapshot, verifyCheckoutSignature } from "@/lib/payments/razorpay-core";
import {
  fetchRazorpayPayment,
  getRazorpayApiConfig,
  RazorpayConfigurationError,
} from "@/lib/payments/razorpay";
import { createAdminClient } from "@/lib/supabase/admin";

const requestSchema = z.object({
  razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9_-]{1,90}$/),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9_-]{1,90}$/),
  razorpay_signature: z.string().regex(/^[\da-f]{64}$/i),
}).strict();

function jsonResponse(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  const auth = await getAuthorizationContext();
  if (auth.error) {
    return jsonResponse(
      { error: auth.error },
      auth.error === "You must be signed in." ? 401 : 500,
    );
  }
  if (auth.role !== "student") {
    return jsonResponse({ error: "Only student accounts can verify course payments." }, 403);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }
  const parsedBody = requestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return jsonResponse({ error: "Payment verification details are invalid." }, 400);
  }

  let apiConfig: ReturnType<typeof getRazorpayApiConfig>;
  try {
    apiConfig = getRazorpayApiConfig();
  } catch (error) {
    if (error instanceof RazorpayConfigurationError) {
      return jsonResponse({ error: "Payment processing is not configured." }, 503);
    }
    throw error;
  }

  const details = parsedBody.data;
  if (!verifyCheckoutSignature(
    details.razorpay_order_id,
    details.razorpay_payment_id,
    details.razorpay_signature,
    apiConfig.keySecret,
  )) {
    return jsonResponse({ error: "Payment signature is invalid." }, 400);
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return jsonResponse({ error: "Payment verification is unavailable." }, 503);
  }

  const { data: payment, error: paymentError } = await admin
    .from("payments")
    .select("id, user_id, amount, gst, currency, status, razorpay_order_id, razorpay_payment_id")
    .eq("razorpay_order_id", details.razorpay_order_id)
    .maybeSingle();

  if (paymentError) {
    console.error("Unable to load payment for verification.", paymentError.message);
    return jsonResponse({ error: "Payment verification is unavailable." }, 503);
  }
  if (!payment || payment.user_id !== auth.user.id) {
    return jsonResponse({ error: "Payment order was not found for this account." }, 404);
  }

  let amountSubunits: number;
  try {
    amountSubunits = totalToSubunits(payment.amount, payment.gst);
  } catch {
    return jsonResponse({ error: "The stored payment amount is invalid." }, 500);
  }

  let providerPayment: Awaited<ReturnType<typeof fetchRazorpayPayment>>;
  try {
    providerPayment = await fetchRazorpayPayment(details.razorpay_payment_id);
  } catch (error) {
    console.error("Unable to verify payment with Razorpay.", {
      paymentId: payment.id,
      error: error instanceof Error ? error.message : "Unknown provider error",
    });
    return jsonResponse({ error: "Payment status could not be confirmed with Razorpay." }, 503);
  }

  const validation = validatePaymentSnapshot(providerPayment, {
    paymentId: details.razorpay_payment_id,
    orderId: details.razorpay_order_id,
    amountSubunits,
    currency: payment.currency,
  });
  if (!validation.ok) {
    return jsonResponse({ error: "Razorpay payment details do not match this order." }, 409);
  }

  if (validation.status === "authorized" || validation.status === "created") {
    return jsonResponse({ status: "processing", orderId: details.razorpay_order_id }, 202);
  }

  if (validation.status === "failed") {
    const { data: failureOutcome, error: failureError } = await admin.rpc("fail_razorpay_payment", {
      p_order_id: details.razorpay_order_id,
      p_amount_subunits: amountSubunits,
      p_currency: payment.currency,
    });
    if (failureError) {
      console.error("Unable to record Razorpay's failed payment status.", failureError.message);
      return jsonResponse({ error: "Payment status could not be recorded." }, 503);
    }
    if (failureOutcome === "already_paid") {
      return jsonResponse({ status: "paid", orderId: details.razorpay_order_id }, 200);
    }
    if (failureOutcome !== "failed") {
      return jsonResponse({ error: "The failed payment could not be associated with this order." }, 409);
    }
    return jsonResponse({ status: "failed", orderId: details.razorpay_order_id }, 200);
  }

  const { data: finalizationOutcome, error: finalizationError } = await admin.rpc("finalize_razorpay_payment", {
    p_order_id: details.razorpay_order_id,
    p_payment_id: details.razorpay_payment_id,
    p_amount_subunits: amountSubunits,
    p_currency: payment.currency,
  });
  if (finalizationError) {
    console.error("Unable to atomically finalize the verified payment.", finalizationError.message);
    return jsonResponse({ error: "Verified payment could not be recorded." }, 503);
  }
  if (finalizationOutcome !== "captured" && finalizationOutcome !== "already_paid") {
    return jsonResponse({ error: "Verified payment could not be associated with this order." }, 409);
  }

  return jsonResponse({
    status: "paid",
    orderId: details.razorpay_order_id,
    paymentId: details.razorpay_payment_id,
  }, 200);
}
