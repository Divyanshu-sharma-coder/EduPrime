import "server-only";
import { z } from "zod";

const apiBaseUrl = "https://api.razorpay.com/v1";

const razorpayOrderSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int().safe(),
  currency: z.string().length(3),
  receipt: z.string().optional(),
  status: z.string().optional(),
});

const razorpayPaymentSchema = z.object({
  id: z.string().min(1),
  order_id: z.string().min(1),
  amount: z.number().int().safe(),
  currency: z.string().length(3),
  status: z.string().min(1),
  method: z.string().max(40).optional(),
});

export class RazorpayConfigurationError extends Error {
  constructor() {
    super("Razorpay credentials are not configured.");
    this.name = "RazorpayConfigurationError";
  }
}

export class RazorpayApiError extends Error {
  constructor(readonly status: number) {
    super("Razorpay request failed.");
    this.name = "RazorpayApiError";
  }
}

export function getRazorpayApiConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) throw new RazorpayConfigurationError();
  return { keyId, keySecret };
}

export function getRazorpayWebhookSecret() {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) throw new RazorpayConfigurationError();
  return secret;
}

async function razorpayRequest<T>(
  path: string,
  init: RequestInit,
  schema: z.ZodType<T>,
) {
  const { keyId, keySecret } = getRazorpayApiConfig();
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      ...init.headers,
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) throw new RazorpayApiError(response.status);
  const payload: unknown = await response.json();
  return schema.parse(payload);
}

export function createRazorpayOrder(input: {
  amount: number;
  currency: string;
  receipt: string;
  paymentId: string;
}) {
  return razorpayRequest("/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: input.amount,
      currency: input.currency,
      receipt: input.receipt,
      notes: { payment_id: input.paymentId },
    }),
  }, razorpayOrderSchema);
}

export function fetchRazorpayPayment(paymentId: string) {
  return razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`, {
    method: "GET",
  }, razorpayPaymentSchema);
}
