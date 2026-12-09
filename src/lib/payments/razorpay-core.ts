import { createHmac, timingSafeEqual } from "node:crypto";

export type RazorpayPaymentSnapshot = {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
};

export type PaymentExpectation = {
  paymentId: string;
  orderId: string;
  amountSubunits: number;
  currency: string;
};

export type SupportedPaymentStatus = "captured" | "authorized" | "failed" | "created";

function isSupportedPaymentStatus(status: string): status is SupportedPaymentStatus {
  return status === "captured"
    || status === "authorized"
    || status === "failed"
    || status === "created";
}

function decimalToSubunits(value: number | string) {
  const text = String(value);
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new Error("Course price must be a non-negative amount with at most two decimal places.");

  const wholeUnits = Number(match[1]);
  if (!Number.isSafeInteger(wholeUnits) || wholeUnits > Math.floor(Number.MAX_SAFE_INTEGER / 100)) {
    throw new Error("Course price is outside Razorpay's supported amount range.");
  }
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const subunits = wholeUnits * 100 + Number(fraction || "0");
  if (!Number.isSafeInteger(subunits)) {
    throw new Error("Course price is outside Razorpay's supported amount range.");
  }
  return subunits;
}

export function amountToSubunits(value: number | string) {
  const subunits = decimalToSubunits(value);
  if (subunits < 100) throw new Error("Course price must be at least INR 1.00.");
  return subunits;
}

export function totalToSubunits(amount: number | string, tax: number | string) {
  const total = decimalToSubunits(amount) + decimalToSubunits(tax);
  if (total < 100 || !Number.isSafeInteger(total)) {
    throw new Error("Course total is outside Razorpay's supported amount range.");
  }
  return total;
}

function verifyHmac(message: string | Uint8Array, signature: string, secret: string) {
  if (!/^[\da-f]{64}$/i.test(signature) || !secret) return false;
  const expected = createHmac("sha256", secret).update(message).digest();
  const provided = Buffer.from(signature, "hex");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string, secret: string) {
  return verifyHmac(`${orderId}|${paymentId}`, signature, secret);
}

export function verifyWebhookSignature(rawBody: Uint8Array, signature: string, secret: string) {
  return verifyHmac(rawBody, signature, secret);
}

export function validatePaymentSnapshot(
  payment: RazorpayPaymentSnapshot,
  expected: PaymentExpectation,
) {
  if (payment.id !== expected.paymentId) return { ok: false as const, reason: "payment_id_mismatch" };
  if (payment.order_id !== expected.orderId) return { ok: false as const, reason: "order_id_mismatch" };
  if (payment.amount !== expected.amountSubunits) return { ok: false as const, reason: "amount_mismatch" };
  if (payment.currency !== expected.currency) return { ok: false as const, reason: "currency_mismatch" };
  if (!isSupportedPaymentStatus(payment.status)) {
    return { ok: false as const, reason: "payment_not_final" };
  }
  return { ok: true as const, status: payment.status };
}
