import { z } from "zod";
import { getAuthorizationContext } from "@/lib/auth/authorization";
import { amountToSubunits, totalToSubunits } from "@/lib/payments/razorpay-core";
import {
  createRazorpayOrder,
  getRazorpayApiConfig,
  RazorpayApiError,
  RazorpayConfigurationError,
} from "@/lib/payments/razorpay";
import { createAdminClient } from "@/lib/supabase/admin";

const requestSchema = z.object({
  courseId: z.string().uuid(),
}).strict();

const reservationSchema = z.object({
  outcome: z.string(),
  payment_id: z.string().uuid().nullable(),
  course_id: z.string().uuid().nullable(),
  amount: z.union([z.number(), z.string()]).nullable(),
  gst: z.union([z.number(), z.string()]).nullable(),
  currency: z.string().nullable(),
  status: z.string().nullable(),
  razorpay_order_id: z.string().nullable(),
  is_new: z.boolean(),
});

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
    return jsonResponse({ error: "Only student accounts can create course orders." }, 403);
  }

  const idempotencyKey = z.string().uuid().safeParse(request.headers.get("idempotency-key"));
  if (!idempotencyKey.success) {
    return jsonResponse({ error: "A valid Idempotency-Key header is required." }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }
  const parsedBody = requestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return jsonResponse({ error: "Provide a valid courseId." }, 400);
  }

  try {
    getRazorpayApiConfig();
  } catch (error) {
    if (error instanceof RazorpayConfigurationError) {
      return jsonResponse({ error: "Payment processing is not configured." }, 503);
    }
    throw error;
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return jsonResponse({ error: "Payment processing is not configured." }, 503);
  }

  const { data: reservationData, error: reservationError } = await admin.rpc("reserve_razorpay_payment", {
    p_user_id: auth.user.id,
    p_course_id: parsedBody.data.courseId,
    p_idempotency_key: idempotencyKey.data,
  });
  if (reservationError) {
    console.error("Unable to reserve a course payment.", reservationError.message);
    return jsonResponse({ error: "Unable to start checkout." }, 503);
  }

  const parsedReservation = z.array(reservationSchema).safeParse(reservationData);
  const reservation = parsedReservation.success ? parsedReservation.data[0] : undefined;
  if (!reservation) {
    return jsonResponse({ error: "Unable to confirm the payment reservation." }, 500);
  }

  if (reservation.outcome === "unauthorized") {
    return jsonResponse({ error: "Only student accounts can create course orders." }, 403);
  }
  if (reservation.outcome === "already_enrolled") {
    return jsonResponse({ error: "You already have active access to this course." }, 409);
  }
  if (reservation.outcome === "already_paid") {
    return jsonResponse({ error: "This course already has a verified payment." }, 409);
  }
  if (reservation.outcome === "course_unavailable") {
    return jsonResponse({ error: "This course is not available for purchase." }, 404);
  }
  if (reservation.outcome === "invalid_price") {
    return jsonResponse({ error: "This course cannot be purchased online." }, 400);
  }
  if (reservation.outcome === "invalid_request" || reservation.outcome === "idempotency_conflict") {
    return jsonResponse({ error: "The order request could not be accepted." }, 400);
  }

  if (!reservation.payment_id || reservation.amount === null || reservation.gst === null || !reservation.currency) {
    return jsonResponse({ error: "The payment reservation is incomplete." }, 500);
  }

  let amountSubunits: number;
  try {
    amountToSubunits(reservation.amount);
    amountSubunits = totalToSubunits(reservation.amount, reservation.gst);
  } catch {
    return jsonResponse({ error: "The server-calculated course amount is invalid." }, 500);
  }

  if (reservation.razorpay_order_id) {
    return jsonResponse({
      paymentId: reservation.payment_id,
      orderId: reservation.razorpay_order_id,
      amount: amountSubunits,
      currency: reservation.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      reused: true,
    }, 200);
  }

  if (!reservation.is_new) {
    return jsonResponse({ error: "Order creation is already in progress. Retry shortly." }, 409);
  }

  let providerOrder: Awaited<ReturnType<typeof createRazorpayOrder>>;
  try {
    providerOrder = await createRazorpayOrder({
      amount: amountSubunits,
      currency: reservation.currency,
      receipt: reservation.payment_id,
      paymentId: reservation.payment_id,
    });
  } catch (error) {
    if (error instanceof RazorpayApiError && error.status >= 400 && error.status < 500) {
      const { data: markedFailed, error: markFailedError } = await admin.rpc("fail_razorpay_order_creation", {
        p_payment_id: reservation.payment_id,
      });
      if (markFailedError || markedFailed !== true) {
        console.error("Razorpay rejected the order, but the reservation could not be marked failed.", {
          paymentId: reservation.payment_id,
          error: markFailedError?.message,
        });
        return jsonResponse({ error: "The order request failed and needs support review." }, 503);
      }
      return jsonResponse({ error: "Razorpay rejected the order request." }, 502);
    }
    console.error("Razorpay order creation did not complete.", {
      paymentId: reservation.payment_id,
      error: error instanceof Error ? error.message : "Unknown provider error",
    });
    return jsonResponse({ error: "Unable to confirm order creation. Retry using the same Idempotency-Key." }, 503);
  }

  if (
    providerOrder.amount !== amountSubunits
    || providerOrder.currency !== reservation.currency
    || (providerOrder.receipt !== undefined && providerOrder.receipt !== reservation.payment_id)
  ) {
    console.error("Razorpay returned an order with unexpected amount details.", {
      paymentId: reservation.payment_id,
    });
    return jsonResponse({ error: "Razorpay order details did not match the reserved payment." }, 502);
  }

  const { data: attached, error: attachError } = await admin.rpc("attach_razorpay_order", {
    p_payment_id: reservation.payment_id,
    p_order_id: providerOrder.id,
  });
  if (attachError || attached !== true) {
    console.error("Unable to associate the Razorpay order with its payment.", {
      paymentId: reservation.payment_id,
      error: attachError?.message,
    });
    return jsonResponse({ error: "The order was created but could not be recorded. Contact support before retrying." }, 503);
  }

  return jsonResponse({
    paymentId: reservation.payment_id,
    orderId: providerOrder.id,
    amount: amountSubunits,
    currency: reservation.currency,
    keyId: process.env.RAZORPAY_KEY_ID,
    reused: false,
  }, 201);
}
