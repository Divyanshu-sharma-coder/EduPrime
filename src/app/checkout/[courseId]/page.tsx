import { redirect, notFound } from "next/navigation";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/site-shell";
import { PaymentCheckout } from "@/components/payment-checkout";
import { getCourseThumbnailUrl } from "@/lib/courses";
import { createClient } from "@/lib/supabase/server";

export const instant = false;

export default async function CheckoutPage({
  params,
}: {
  params: Promise<{ courseId: string }>;
}) {
  const { courseId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(courseId)) {
    notFound();
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/checkout/${courseId}`)}`);
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) throw new Error("Unable to verify your account permissions.");
  if (profile?.role !== "student") {
    return (
      <>
        <Navbar />
        <main className="public-main checkout-page">
          <section className="checkout-section">
            <div className="checkout-wrap checkout-message">
              <span className="section-kicker">Student checkout</span>
              <h1>Use a student account to purchase this course.</h1>
              <p>Teacher, admin, and developer accounts cannot create student course orders.</p>
            </div>
          </section>
        </main>
        <Footer />
      </>
    );
  }

  const { data: course, error: courseError } = await supabase
    .from("published_course_catalog")
    .select("id, slug, title, thumbnail, price, teacher_name")
    .eq("id", courseId)
    .maybeSingle();

  if (courseError) throw new Error("Unable to load the published course.");
  if (!course) notFound();

  const price = Number(course.price);
  if (!Number.isFinite(price) || price < 0) {
    throw new Error("This course has an invalid price.");
  }

  return (
    <>
      <Navbar />
      <PaymentCheckout
        course={{
          id: course.id,
          slug: course.slug,
          title: course.title,
          teacherName: course.teacher_name,
          thumbnail: getCourseThumbnailUrl(course.thumbnail),
          price,
        }}
        email={user.email}
      />
      <Footer />
    </>
  );
}
