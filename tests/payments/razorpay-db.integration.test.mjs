import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_TEST_URL;
const serviceRoleKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const localHosts = new Set(["http://127.0.0.1:54321", "http://localhost:54321"]);
const enabled = Boolean(supabaseUrl && serviceRoleKey && localHosts.has(supabaseUrl));
const skip = enabled ? undefined : "Set SUPABASE_TEST_URL and SUPABASE_TEST_SERVICE_ROLE_KEY for a local Supabase database.";

if (supabaseUrl && !localHosts.has(supabaseUrl)) {
  throw new Error("Payment database integration tests are restricted to local Supabase URLs.");
}

const testClient = enabled
  ? createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

async function createFixture(t) {
  if (!testClient) throw new Error("Local Supabase test client is unavailable.");
  const suffix = randomUUID().replaceAll("-", "");
  const createdUsers = [];
  let courseId;

  t.after(async () => {
    if (courseId) {
      const { data: payments, error: paymentReadError } = await testClient
        .from("payments")
        .select("razorpay_order_id")
        .eq("course_id", courseId);
      if (paymentReadError) throw paymentReadError;
      const orderIds = (payments ?? [])
        .map((payment) => payment.razorpay_order_id)
        .filter((orderId) => typeof orderId === "string");
      if (orderIds.length) {
        const { error: eventsError } = await testClient
          .from("razorpay_webhook_events")
          .delete()
          .in("order_id", orderIds);
        if (eventsError) throw eventsError;
      }

      const { error: paymentsError } = await testClient.from("payments").delete().eq("course_id", courseId);
      if (paymentsError) throw paymentsError;
      const { error: courseError } = await testClient.from("courses").delete().eq("id", courseId);
      if (courseError) throw courseError;
    }
    for (const userId of createdUsers) {
      const { error } = await testClient.auth.admin.deleteUser(userId);
      if (error) throw error;
    }
  });

  async function createUser(role) {
    const { data, error } = await testClient.auth.admin.createUser({
      email: `razorpay-${role}-${suffix}-${createdUsers.length}@example.test`,
      password: `${randomUUID()}Aa1!`,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("Unable to create integration-test user.");
    createdUsers.push(data.user.id);
    if (role !== "student") {
      const { error: roleError } = await testClient
        .from("profiles")
        .update({ role })
        .eq("id", data.user.id);
      if (roleError) throw roleError;
    }
    return data.user.id;
  }

  const studentId = await createUser("student");
  const teacherId = await createUser("teacher");
  courseId = randomUUID();
  const { error: courseError } = await testClient.from("courses").insert({
    id: courseId,
    slug: `razorpay-test-${suffix}`,
    title: "Razorpay integration test course",
    description: "Ephemeral local integration-test fixture.",
    price: 149.5,
    level: "test",
    teacher_id: teacherId,
    status: "published",
  });
  if (courseError) throw courseError;

  return { studentId, teacherId, courseId };
}

async function reserve(studentId, courseId, idempotencyKey = randomUUID()) {
  const { data, error } = await testClient.rpc("reserve_razorpay_payment", {
    p_user_id: studentId,
    p_course_id: courseId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  assert.equal(data?.length, 1);
  return data[0];
}

async function attachOrder(paymentId) {
  const orderId = `order_${randomUUID().replaceAll("-", "")}`;
  const { data, error } = await testClient.rpc("attach_razorpay_order", {
    p_payment_id: paymentId,
    p_order_id: orderId,
  });
  if (error) throw error;
  assert.equal(data, true);
  return orderId;
}

async function readPayment(paymentId) {
  const { data, error } = await testClient.from("payments")
    .select("id, user_id, course_id, amount, gst, currency, status, razorpay_order_id, razorpay_payment_id")
    .eq("id", paymentId)
    .single();
  if (error) throw error;
  return data;
}

async function countEnrollments(studentId, courseId) {
  const { count, error } = await testClient.from("enrollments")
    .select("id", { count: "exact", head: true })
    .eq("user_id", studentId)
    .eq("course_id", courseId);
  if (error) throw error;
  return count;
}

function dbTest(name, run) {
  test(name, { skip }, run);
}

dbTest("rejects order reservations for non-student accounts", async (t) => {
  const { teacherId, courseId } = await createFixture(t);
  const result = await reserve(teacherId, courseId);
  assert.equal(result.outcome, "unauthorized");
});

dbTest("reuses repeated requests and serializes concurrent order reservations", async (t) => {
  const { studentId, courseId } = await createFixture(t);
  const idempotencyKey = randomUUID();
  const first = await reserve(studentId, courseId, idempotencyKey);
  const repeated = await reserve(studentId, courseId, idempotencyKey);
  assert.equal(first.outcome, "created");
  assert.equal(repeated.payment_id, first.payment_id);

  const concurrent = await Promise.all([
    reserve(studentId, courseId),
    reserve(studentId, courseId),
  ]);
  assert.equal(concurrent[0].payment_id, first.payment_id);
  assert.equal(concurrent[1].payment_id, first.payment_id);

  const { count, error } = await testClient.from("payments")
    .select("id", { count: "exact", head: true })
    .eq("user_id", studentId)
    .eq("course_id", courseId);
  if (error) throw error;
  assert.equal(count, 1);
});

dbTest("rejects incorrect capture amounts and leaves payment pending without enrollment", async (t) => {
  const { studentId, courseId } = await createFixture(t);
  const reservation = await reserve(studentId, courseId);
  const orderId = await attachOrder(reservation.payment_id);
  const { data, error } = await testClient.rpc("finalize_razorpay_payment", {
    p_order_id: orderId,
    p_payment_id: `pay_${randomUUID().replaceAll("-", "")}`,
    p_amount_subunits: 14949,
    p_currency: "INR",
  });
  if (error) throw error;
  assert.equal(data, "amount_or_currency_mismatch");
  assert.equal((await readPayment(reservation.payment_id)).status, "pending");
  assert.equal(await countEnrollments(studentId, courseId), 0);
});

dbTest("records failed orders without granting access and permits a later captured retry", async (t) => {
  const { studentId, courseId } = await createFixture(t);
  const reservation = await reserve(studentId, courseId);
  const orderId = await attachOrder(reservation.payment_id);
  const paymentId = `pay_${randomUUID().replaceAll("-", "")}`;

  const { data: failedOutcome, error: failedError } = await testClient.rpc("process_razorpay_webhook_event", {
    p_event_id: `evt_${randomUUID()}`,
    p_event_type: "payment.failed",
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_payment_status: "failed",
    p_amount_subunits: 14950,
    p_currency: "INR",
  });
  if (failedError) throw failedError;
  assert.equal(failedOutcome, "failed");
  assert.equal((await readPayment(reservation.payment_id)).status, "failed");
  assert.equal(await countEnrollments(studentId, courseId), 0);

  const retry = await reserve(studentId, courseId);
  assert.equal(retry.payment_id, reservation.payment_id);
  assert.equal(retry.razorpay_order_id, orderId);

  const { data: capturedOutcome, error: capturedError } = await testClient.rpc("finalize_razorpay_payment", {
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_amount_subunits: 14950,
    p_currency: "INR",
  });
  if (capturedError) throw capturedError;
  assert.equal(capturedOutcome, "captured");
  assert.equal((await readPayment(reservation.payment_id)).status, "paid");
  assert.equal(await countEnrollments(studentId, courseId), 1);
});

dbTest("processes duplicate webhook events and concurrent deliveries idempotently", async (t) => {
  const { studentId, courseId } = await createFixture(t);
  const reservation = await reserve(studentId, courseId);
  const orderId = await attachOrder(reservation.payment_id);
  const eventId = `evt_${randomUUID()}`;
  const paymentId = `pay_${randomUUID().replaceAll("-", "")}`;
  const event = {
    p_event_id: eventId,
    p_event_type: "payment.captured",
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_payment_status: "captured",
    p_amount_subunits: 14950,
    p_currency: "INR",
  };

  const outcomes = await Promise.all([
    testClient.rpc("process_razorpay_webhook_event", event),
    testClient.rpc("process_razorpay_webhook_event", event),
  ]);
  for (const result of outcomes) {
    if (result.error) throw result.error;
  }
  assert.deepEqual(outcomes.map((result) => result.data).sort(), ["captured", "duplicate"]);

  const repeated = await testClient.rpc("process_razorpay_webhook_event", event);
  if (repeated.error) throw repeated.error;
  assert.equal(repeated.data, "duplicate");
  assert.equal((await readPayment(reservation.payment_id)).status, "paid");
  assert.equal(await countEnrollments(studentId, courseId), 1);

  const { count, error } = await testClient.from("razorpay_webhook_events")
    .select("event_id", { count: "exact", head: true })
    .eq("event_id", eventId);
  if (error) throw error;
  assert.equal(count, 1);
});

dbTest("finalizes repeated captures without creating duplicate enrollments", async (t) => {
  const { studentId, courseId } = await createFixture(t);
  const reservation = await reserve(studentId, courseId);
  const orderId = await attachOrder(reservation.payment_id);
  const paymentId = `pay_${randomUUID().replaceAll("-", "")}`;
  const args = {
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_amount_subunits: 14950,
    p_currency: "INR",
  };

  const first = await testClient.rpc("finalize_razorpay_payment", args);
  const repeated = await testClient.rpc("finalize_razorpay_payment", args);
  if (first.error) throw first.error;
  if (repeated.error) throw repeated.error;
  assert.equal(first.data, "captured");
  assert.equal(repeated.data, "already_paid");
  assert.equal(await countEnrollments(studentId, courseId), 1);
});

dbTest("does not regress a captured payment when a failed event arrives later", async (t) => {
  const { studentId, courseId } = await createFixture(t);
  const reservation = await reserve(studentId, courseId);
  const orderId = await attachOrder(reservation.payment_id);
  const paymentId = `pay_${randomUUID().replaceAll("-", "")}`;

  const { data: captured, error: capturedError } = await testClient.rpc("finalize_razorpay_payment", {
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_amount_subunits: 14950,
    p_currency: "INR",
  });
  if (capturedError) throw capturedError;
  assert.equal(captured, "captured");

  const { data: failed, error: failedError } = await testClient.rpc("process_razorpay_webhook_event", {
    p_event_id: `evt_${randomUUID()}`,
    p_event_type: "payment.failed",
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_payment_status: "failed",
    p_amount_subunits: 14950,
    p_currency: "INR",
  });
  if (failedError) throw failedError;
  assert.equal(failed, "already_paid");
  assert.equal((await readPayment(reservation.payment_id)).status, "paid");
  assert.equal(await countEnrollments(studentId, courseId), 1);
});
