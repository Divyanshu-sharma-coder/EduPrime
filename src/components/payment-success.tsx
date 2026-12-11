"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, CircleCheck, Clock3, LoaderCircle, RotateCw, ShieldCheck } from "lucide-react";
import { z } from "zod";

const paymentStatusSchema = z.object({
  status: z.enum(["pending", "paid", "failed", "refunded"]),
  courseId: z.string().uuid(),
  amount: z.number().finite().nonnegative(),
  currency: z.string().length(3),
  transactionReference: z.string().min(1),
  paymentDate: z.string().min(1),
  method: z.string().max(40).optional(),
});

type PaymentStatus = z.infer<typeof paymentStatusSchema>["status"];

function formatCurrency(amount: number, currency: string) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(amount);
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function PaymentSuccess({
  orderId,
  courseId,
  courseTitle,
  thumbnail,
  initialStatus,
  amount: initialAmount,
  currency: initialCurrency,
  transactionReference: initialReference,
  paymentDate: initialPaymentDate,
}: {
  orderId: string;
  courseId: string;
  courseTitle: string;
  thumbnail: string | null;
  initialStatus: PaymentStatus;
  amount: number;
  currency: string;
  transactionReference: string;
  paymentDate: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<PaymentStatus>(initialStatus);
  const [amount, setAmount] = useState(initialAmount);
  const [currency, setCurrency] = useState(initialCurrency);
  const [transactionReference, setTransactionReference] = useState(initialReference);
  const [paymentDate, setPaymentDate] = useState(initialPaymentDate);
  const [paymentMethod, setPaymentMethod] = useState<string | undefined>();
  const [checking, setChecking] = useState(initialStatus === "pending");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;

    async function checkStatus() {
      try {
        const response = await fetch(`/api/payments/status?orderId=${encodeURIComponent(orderId)}`, {
          cache: "no-store",
        });
        if (response.status === 401) {
          const next = `/checkout/success?orderId=${encodeURIComponent(orderId)}`;
          router.replace(`/login?next=${encodeURIComponent(next)}`);
          return;
        }

        const payload: unknown = await response.json();
        if (!response.ok) {
          const parsedError = z.object({ error: z.string() }).safeParse(payload);
          throw new Error(parsedError.success ? parsedError.data.error : "Payment status is not available yet.");
        }

        const parsed = paymentStatusSchema.safeParse(payload);
        if (!parsed.success) throw new Error("The payment service returned an invalid status.");
        if (!active) return;

        setStatus(parsed.data.status);
        setAmount(parsed.data.amount);
        setCurrency(parsed.data.currency);
        setTransactionReference(parsed.data.transactionReference);
        setPaymentDate(parsed.data.paymentDate);
        setPaymentMethod(parsed.data.method);
        setStatusError(null);
        setChecking(false);
        if (parsed.data.status === "pending") {
          timeout = setTimeout(() => void checkStatus(), 4000);
        }
      } catch (error) {
        if (!active) return;
        setStatusError(error instanceof Error ? error.message : "Payment status is not available yet.");
        setChecking(false);
        timeout = setTimeout(() => void checkStatus(), 5000);
      }
    }

    void checkStatus();
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [orderId, retry, router]);

  const paid = status === "paid";
  const pending = status === "pending";
  const failed = status === "failed" || status === "refunded";
  const displayedDate = paid ? formatDate(paymentDate) : null;

  return (
    <main className="public-main checkout-page">
      <section className="checkout-section success-section">
        <div className="checkout-wrap">
          <div className={`success-card ${paid ? "is-paid" : pending ? "is-pending" : "is-failed"}`} aria-live="polite">
            <div className="success-status-icon">
              {paid ? <CircleCheck size={34} /> : pending ? <Clock3 size={32} /> : <RotateCw size={30} />}
            </div>
            <span className="section-kicker">
              {paid ? "Payment confirmed" : pending ? "Confirmation in progress" : "Payment update"}
            </span>
            <h1>{paid ? "Payment successful." : pending ? "We’re confirming your payment." : status === "refunded" ? "This payment was refunded." : "Payment was not completed."}</h1>
            <p className="success-intro">
              {paid
                ? "Your payment is verified and your enrollment is active. Continue to your learning dashboard."
                : pending
                  ? "Your payment is being checked securely. This page will update automatically; please do not pay again while it is processing."
                  : status === "refunded"
                    ? "The payment was refunded. Contact support if you need help with your course access."
                    : "No course access has been granted. You can return to checkout and try again."}
            </p>

            <div className="success-course">
              <div className="success-thumbnail">
                {thumbnail
                  ? <Image src={thumbnail} alt="" fill sizes="100px" unoptimized />
                  : <span aria-hidden="true">{courseTitle.slice(0, 1).toUpperCase()}</span>}
              </div>
              <div><span className="section-kicker">Course</span><h2>{courseTitle}</h2></div>
            </div>

            <div className="success-summary">
              <div><span>{paid ? "Amount paid" : "Order amount"}</span><strong>{formatCurrency(amount, currency)}</strong></div>
              <div><span>{paid ? "Transaction reference" : "Order reference"}</span><strong className="success-reference">{transactionReference}</strong></div>
              <div><span>Payment date</span><strong>{displayedDate ?? (pending ? "Awaiting confirmation" : "—")}</strong></div>
              {paid && paymentMethod ? <div><span>Payment method</span><strong>{paymentMethod.replaceAll("_", " ")}</strong></div> : null}
            </div>

            {pending ? (
              <div className="success-processing">
                <LoaderCircle className="spin" size={18} />
                <span>{checking ? "Checking verified payment status…" : statusError ?? "Waiting for payment confirmation…"}</span>
              </div>
            ) : null}
            {paid ? (
              <div className="success-confirmation"><ShieldCheck size={18} /><span>Confirmed by EduPrime’s secure payment system</span></div>
            ) : null}
            {failed && statusError ? <p className="checkout-error" role="alert">{statusError}</p> : null}
            {!paid && statusError ? (
              <button className="btn btn-outline success-retry" type="button" onClick={() => { setChecking(true); setRetry((value) => value + 1); }}>
                Check status again <RotateCw size={15} />
              </button>
            ) : null}

            {paid ? (
              <Link className="btn btn-gold success-action" href="/dashboard">
                Start learning <ArrowRight size={17} />
              </Link>
            ) : failed ? (
              <Link className="btn btn-gold success-action" href={`/checkout/${encodeURIComponent(courseId)}`}>
                Return to checkout <ArrowRight size={17} />
              </Link>
            ) : (
              <span className="success-no-access"><Check size={15} /> Access will appear once payment is verified.</span>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
