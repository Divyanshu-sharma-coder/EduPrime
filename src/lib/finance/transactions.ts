import "server-only";
import { requireFinanceAccess } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

export type FinanceTransaction = {
  transactionId: string;
  studentId: string;
  studentName: string;
  courseName: string;
  amount: number;
  currency: string;
  gst: number;
  paymentStatus: string;
  transactionDate: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  refundStatus: string;
};

type FinanceTransactionsResult =
  | { data: FinanceTransaction[]; page: number; hasMore: boolean }
  | { error: string; status: 401 | 403 | 500 };

export async function listFinanceTransactions(page = 1): Promise<FinanceTransactionsResult> {
  const auth = await requireFinanceAccess();
  if (auth.error) {
    return { error: auth.error, status: auth.status };
  }

  const pageSize = 25;
  const admin = createAdminClient();
  const { data: payments, error } = await admin
    .from("payments")
    .select("id, user_id, course_id, amount, currency, gst, razorpay_order_id, razorpay_payment_id, status, refund_status, created_at")
    .order("created_at", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);

  if (error) return { error: "Unable to load transaction records.", status: 500 };

  const userIds = [...new Set((payments ?? []).map((payment) => payment.user_id))];
  const courseIds = [...new Set((payments ?? []).map((payment) => payment.course_id))];
  const [{ data: profiles, error: profilesError }, { data: courses, error: coursesError }] = await Promise.all([
    userIds.length
      ? admin.from("profiles").select("id, name").in("id", userIds)
      : Promise.resolve({ data: [], error: null }),
    courseIds.length
      ? admin.from("courses").select("id, title").in("id", courseIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (profilesError || coursesError) return { error: "Unable to load transaction details.", status: 500 };

  const profileNames = new Map((profiles ?? []).map((profile) => [profile.id, profile.name]));
  const courseNames = new Map((courses ?? []).map((course) => [course.id, course.title]));
  const data = (payments ?? []).map((payment) => ({
    transactionId: payment.id,
    studentId: payment.user_id,
    studentName: profileNames.get(payment.user_id) || "Unnamed student",
    courseName: courseNames.get(payment.course_id) || "Unavailable course",
    amount: Number(payment.amount),
    currency: payment.currency,
    gst: Number(payment.gst),
    paymentStatus: payment.status,
    transactionDate: payment.created_at,
    razorpayOrderId: payment.razorpay_order_id,
    razorpayPaymentId: payment.razorpay_payment_id,
    refundStatus: payment.refund_status,
  }));

  return { data, page, hasMore: (payments ?? []).length === pageSize };
}
