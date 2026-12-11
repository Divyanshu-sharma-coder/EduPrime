import { z } from "zod";
import { getAuthorizationContext } from "@/lib/auth/authorization";
import { fetchRazorpayPayment } from "@/lib/payments/razorpay";
import { createAdminClient } from "@/lib/supabase/admin";

const orderIdSchema = z.string().regex(/^order_[A-Za-z0-9_-]{1,90}$/);
const paymentStatusSchema = z.enum(["pending", "paid", "failed", "refunded"]);

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: Request) {
  const auth = await getAuthorizationContext();
  if ("error" in auth) {
    return jsonResponse(
      { error: auth.error },
      auth.error === "You must be signed in." ? 401 : 500,
    );
  }
  if (auth.role !== "student") {
    return jsonResponse({ error: "Only student accounts can view checkout status." }, 403);
  }

  const orderId = orderIdSchema.safeParse(new URL(request.url).searchParams.get("orderId"));
  if (!orderId.success) {
    return jsonResponse({ error: "A valid order ID is required." }, 400);
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return jsonResponse({ error: "Payment status is unavailable." }, 503);
  }

  const { data: payment, error } = await admin
    .from("payments")
    .select("user_id, course_id, amount, gst, currency, status, razorpay_order_id, razorpay_payment_id, created_at, verified_at")
    .eq("user_id", auth.user.id)
    .eq("razorpay_order_id", orderId.data)
    .maybeSingle();

  if (error) {
    console.error("Unable to load payment status.", error.message);
    return jsonResponse({ error: "Payment status is unavailable." }, 503);
  }
  if (!payment || !paymentStatusSchema.safeParse(payment.status).success) {
    return jsonResponse({ error: "Payment order was not found for this account." }, 404);
  }

  let method: string | undefined;
  if (
    payment.status === "paid"
    && payment.razorpay_payment_id
    && process.env.RAZORPAY_KEY_ID
    && process.env.RAZORPAY_KEY_SECRET
  ) {
    try {
      const providerPayment = await fetchRazorpayPayment(payment.razorpay_payment_id);
      if (
        providerPayment.id === payment.razorpay_payment_id
        && providerPayment.order_id === payment.razorpay_order_id
        && providerPayment.status === "captured"
      ) {
        method = providerPayment.method;
      }
    } catch (providerError) {
      console.error("Unable to retrieve optional Razorpay payment method.", {
        orderId: payment.razorpay_order_id,
        error: providerError instanceof Error ? providerError.message : "Unknown provider error",
      });
    }
  }

  return jsonResponse({
    status: payment.status,
    courseId: payment.course_id,
    amount: Number(payment.amount) + Number(payment.gst),
    currency: payment.currency,
    transactionReference: payment.razorpay_payment_id ?? payment.razorpay_order_id,
    paymentDate: payment.verified_at ?? payment.created_at,
    method,
  });
}
