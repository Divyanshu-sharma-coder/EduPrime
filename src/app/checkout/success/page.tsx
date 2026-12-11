import { notFound, redirect } from "next/navigation";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/site-shell";
import { PaymentSuccess } from "@/components/payment-success";
import { getCourseThumbnailUrl } from "@/lib/courses";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const instant = false;

export default async function PaymentSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ orderId?: string | string[] }>;
}) {
  const { orderId } = await searchParams;
  if (typeof orderId !== "string" || !/^order_[A-Za-z0-9_-]{1,90}$/.test(orderId)) {
    notFound();
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const returnPath = `/checkout/success?orderId=${encodeURIComponent(orderId)}`;
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(returnPath)}`);
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) throw new Error("Unable to verify your account permissions.");
  if (profile?.role !== "student") redirect("/dashboard");

  const admin = createAdminClient();
  const { data: payment, error: paymentError } = await admin
    .from("payments")
    .select("user_id, course_id, amount, gst, currency, status, razorpay_order_id, razorpay_payment_id, created_at, verified_at")
    .eq("user_id", user.id)
    .eq("razorpay_order_id", orderId)
    .maybeSingle();

  if (paymentError) throw new Error("Unable to load payment confirmation.");
  if (!payment || !["pending", "paid", "failed", "refunded"].includes(payment.status)) {
    notFound();
  }

  const { data: course, error: courseError } = await admin
    .from("courses")
    .select("id, title, thumbnail")
    .eq("id", payment.course_id)
    .maybeSingle();
  if (courseError) throw new Error("Unable to load the purchased course.");
  if (!course) notFound();

  return (
    <>
      <Navbar />
      <PaymentSuccess
        orderId={orderId}
        courseId={course.id}
        courseTitle={course.title}
        thumbnail={getCourseThumbnailUrl(course.thumbnail)}
        initialStatus={payment.status}
        amount={Number(payment.amount) + Number(payment.gst)}
        currency={payment.currency}
        transactionReference={payment.razorpay_payment_id ?? orderId}
        paymentDate={payment.verified_at ?? payment.created_at}
      />
      <Footer />
    </>
  );
}
