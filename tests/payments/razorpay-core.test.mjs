import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  amountToSubunits,
  totalToSubunits,
  validatePaymentSnapshot,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from "../../src/lib/payments/razorpay-core.ts";

test("converts course amounts to exact INR subunits", () => {
  assert.equal(amountToSubunits("1499.50"), 149950);
  assert.equal(totalToSubunits("1499.50", "269.91"), 176941);
  assert.throws(() => amountToSubunits("0.99"), /at least INR 1.00/);
  assert.throws(() => amountToSubunits("12.345"), /at most two decimal places/);
  assert.throws(() => amountToSubunits("-1.00"), /at most two decimal places/);
});

test("verifies the Checkout signature and rejects invalid or altered values", () => {
  const secret = "test-key-secret";
  const orderId = "order_test123";
  const paymentId = "pay_test456";
  const signature = createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  assert.equal(verifyCheckoutSignature(orderId, paymentId, signature, secret), true);
  assert.equal(verifyCheckoutSignature(orderId, paymentId, "0".repeat(64), secret), false);
  assert.equal(verifyCheckoutSignature(orderId, "pay_changed", signature, secret), false);
  assert.equal(verifyCheckoutSignature(orderId, paymentId, "not-hex", secret), false);
});

test("verifies webhook signatures over the original raw bytes", () => {
  const secret = "test-webhook-secret";
  const rawBody = Buffer.from('{"event":"payment.captured","amount":10000}', "utf8");
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");

  assert.equal(verifyWebhookSignature(rawBody, signature, secret), true);
  assert.equal(verifyWebhookSignature(Buffer.from(`${rawBody.toString()} `), signature, secret), false);
  assert.equal(verifyWebhookSignature(rawBody, "a".repeat(63), secret), false);
});

test("rejects provider payment snapshots that do not match the reserved order", () => {
  const expected = {
    paymentId: "pay_test456",
    orderId: "order_test123",
    amountSubunits: 176941,
    currency: "INR",
  };
  const payment = {
    id: expected.paymentId,
    order_id: expected.orderId,
    amount: expected.amountSubunits,
    currency: expected.currency,
    status: "captured",
  };

  assert.deepEqual(validatePaymentSnapshot(payment, expected), { ok: true, status: "captured" });
  assert.equal(validatePaymentSnapshot({ ...payment, amount: 176940 }, expected).reason, "amount_mismatch");
  assert.equal(validatePaymentSnapshot({ ...payment, currency: "USD" }, expected).reason, "currency_mismatch");
  assert.equal(validatePaymentSnapshot({ ...payment, order_id: "order_other" }, expected).reason, "order_id_mismatch");
  assert.equal(validatePaymentSnapshot({ ...payment, id: "pay_other" }, expected).reason, "payment_id_mismatch");
});

test("treats authorized and created provider states as pending, not captured", () => {
  const expected = {
    paymentId: "pay_test456",
    orderId: "order_test123",
    amountSubunits: 10000,
    currency: "INR",
  };
  const base = {
    id: expected.paymentId,
    order_id: expected.orderId,
    amount: expected.amountSubunits,
    currency: expected.currency,
  };

  assert.deepEqual(validatePaymentSnapshot({ ...base, status: "authorized" }, expected), {
    ok: true,
    status: "authorized",
  });
  assert.deepEqual(validatePaymentSnapshot({ ...base, status: "created" }, expected), {
    ok: true,
    status: "created",
  });
  assert.equal(validatePaymentSnapshot({ ...base, status: "failed" }, expected).status, "failed");
  assert.equal(validatePaymentSnapshot({ ...base, status: "refunded" }, expected).reason, "payment_not_final");
});
