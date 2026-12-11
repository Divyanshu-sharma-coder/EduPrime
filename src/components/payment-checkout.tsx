"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, LoaderCircle, LockKeyhole, ShieldCheck } from "lucide-react";
import { z } from "zod";
import Link from "next/link";

type CheckoutCourse = {
  id: string;
  slug: string;
  title: string;
  teacherName: string;
  thumbnail: string | null;
  price: number;
};

type RazorpayResult = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

type RazorpayOptions = {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: { email?: string };
  theme: { color: string };
  modal: { ondismiss: () => void };
  handler: (result: RazorpayResult) => void | Promise<void>;
};

type RazorpayInstance = {
  open: () => void;
  on: (event: "payment.failed", handler: (event: unknown) => void) => void;
};

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

const orderResponseSchema = z.object({
  paymentId: z.string().uuid(),
  orderId: z.string().min(1),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  keyId: z.string().min(1),
});

let checkoutScriptPromise: Promise<void> | null = null;

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (checkoutScriptPromise) return checkoutScriptPromise;

  checkoutScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => window.Razorpay
      ? resolve()
      : reject(new Error("Razorpay Checkout did not initialize."));
    script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded."));
    document.body.appendChild(script);
  }).catch((error: unknown) => {
    checkoutScriptPromise = null;
    throw error;
  });

  return checkoutScriptPromise;
}

function formatCurrency(amount: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  }).format(amount);
}

export function PaymentCheckout({
  course,
  email,
}: {
  course: CheckoutCourse;
  email: string | undefined;
}) {
  const router = useRouter();
  const busyRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function continueToPayment() {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    setError(null);

    try {
      await loadRazorpayCheckout();
      const orderResponse = await fetch("/api/payments/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({ courseId: course.id }),
      });
      const orderPayload: unknown = await orderResponse.json();
      if (!orderResponse.ok) {
        const message = z.object({ error: z.string() }).safeParse(orderPayload);
        throw new Error(message.success ? message.data.error : "Unable to start secure checkout.");
      }

      const parsedOrder = orderResponseSchema.safeParse(orderPayload);
      if (!parsedOrder.success) {
        throw new Error("The payment service returned incomplete order details.");
      }
      if (!window.Razorpay) {
        throw new Error("Razorpay Checkout is unavailable. Please try again.");
      }

      const order = parsedOrder.data;
      if (order.currency !== "INR" || order.amount !== Math.round(course.price * 100)) {
        throw new Error("The course price changed. Refresh checkout to review the latest amount.");
      }
      const instance = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "EduPrime",
        description: course.title,
        order_id: order.orderId,
        prefill: email ? { email } : undefined,
        theme: { color: "#d8ae5a" },
        modal: {
          ondismiss: () => {
            if (busyRef.current) {
              busyRef.current = false;
              setLoading(false);
              setError("Checkout was closed before payment confirmation.");
            }
          },
        },
        handler: async (result) => {
          try {
            const verificationResponse = await fetch("/api/payments/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(result),
            });
            const verificationPayload: unknown = await verificationResponse.json();
            const verification = z.object({
              status: z.enum(["paid", "processing"]),
            }).safeParse(verificationPayload);

            if (verificationResponse.ok && verification.success) {
              router.replace(`/checkout/success?orderId=${encodeURIComponent(order.orderId)}`);
              return;
            }
            if (verificationResponse.status >= 500) {
              router.replace(`/checkout/success?orderId=${encodeURIComponent(order.orderId)}`);
              return;
            }

            const message = z.object({ error: z.string() }).safeParse(verificationPayload);
            throw new Error(message.success
              ? message.data.error
              : "We couldn't verify the payment response. Please contact support.");
          } catch (verificationError) {
            if (verificationError instanceof TypeError) {
              router.replace(`/checkout/success?orderId=${encodeURIComponent(order.orderId)}`);
              return;
            }
            setError(verificationError instanceof Error
              ? verificationError.message
              : "Payment verification could not be completed.");
            busyRef.current = false;
            setLoading(false);
          }
        },
      });

      instance.on("payment.failed", () => {
        busyRef.current = false;
        setLoading(false);
        setError("Payment was not completed. You can try again.");
      });
      instance.open();
    } catch (checkoutError) {
      setError(checkoutError instanceof Error
        ? checkoutError.message
        : "Unable to start secure checkout. Please try again.");
      busyRef.current = false;
      setLoading(false);
    }
  }

  return (
    <main className="public-main checkout-page">
      <section className="checkout-section">
        <div className="checkout-wrap">
          <Link className="back-link checkout-back" href={`/courses/${encodeURIComponent(course.slug)}`}>
            <ArrowLeft size={16} /> Course details
          </Link>
          <div className="checkout-heading">
            <span className="section-kicker">Secure checkout</span>
            <h1>One step closer to your next milestone.</h1>
            <p>Review your course and payment details before continuing.</p>
          </div>
          <div className="checkout-card">
            <div className="checkout-course">
              <div className="checkout-thumbnail">
                {course.thumbnail
                  ? <Image src={course.thumbnail} alt="" fill sizes="(max-width: 640px) 100vw, 260px" unoptimized />
                  : <span aria-hidden="true">{course.title.slice(0, 1).toUpperCase()}</span>}
              </div>
              <div className="checkout-course-copy">
                <span className="section-kicker">Your course</span>
                <h2>{course.title}</h2>
                <p>Instructor <strong>{course.teacherName}</strong></p>
              </div>
            </div>
            <div className="checkout-breakdown">
              <div><span>Course price</span><strong>{formatCurrency(course.price)}</strong></div>
              <div><span>GST / tax (not configured)</span><strong>{formatCurrency(0)}</strong></div>
              <div className="checkout-total"><span>Total payable</span><strong>{formatCurrency(course.price)}</strong></div>
            </div>
            <div className="checkout-security">
              <ShieldCheck size={19} />
              <p><strong>Secure payment</strong><span>Payments are processed securely by Razorpay. EduPrime never stores your card or banking credentials.</span></p>
              <LockKeyhole size={17} />
            </div>
            {error ? <p className="checkout-error" role="alert">{error}</p> : null}
            <button
              className="btn btn-gold checkout-submit"
              type="button"
              onClick={() => void continueToPayment()}
              disabled={loading}
              aria-busy={loading}
            >
              {loading ? <LoaderCircle className="spin" size={18} /> : null}
              {loading ? "Preparing secure checkout..." : "Continue to payment"}
              {!loading ? <ArrowRight size={17} /> : null}
            </button>
            <p className="checkout-footnote"><Check size={14} /> Your enrollment is activated only after payment verification.</p>
          </div>
        </div>
      </section>
    </main>
  );
}
