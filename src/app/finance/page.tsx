import { redirect } from "next/navigation";
import { listFinanceTransactions } from "@/lib/finance/transactions";

export const instant = false;

function formatCurrency(amount: number, currency: string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount);
}

export default async function FinancePage() {
  const result = await listFinanceTransactions();
  if ("error" in result) {
    if (result.status === 401) redirect("/login?next=%2Ffinance");
    if (result.status === 403) redirect("/dashboard");
    throw new Error(result.error);
  }

  return <main className="control-page finance-page">
    <header className="control-header"><div><span className="section-kicker">Finance department</span><h1>Transaction records</h1><p>Read-only financial details for authorized Finance members.</p></div></header>
    <section className="control-card">
      <div className="control-card-heading"><div><span className="section-kicker">Transactions</span><h2>Recent activity</h2></div><span className="teacher-count">{result.data.length}</span></div>
      {result.data.length === 0 ? <p>No transaction records are available.</p> : <div className="finance-table-wrap">
        <table className="finance-table">
          <thead><tr><th>Transaction</th><th>Student</th><th>Course</th><th>Amount</th><th>Status</th><th>Date</th><th>Provider references</th><th>Refund</th></tr></thead>
          <tbody>{result.data.map((transaction) => <tr key={transaction.transactionId}>
            <td><code>{transaction.transactionId}</code></td>
            <td>{transaction.studentName}<small>{transaction.studentId}</small></td>
            <td>{transaction.courseName}</td>
            <td>{formatCurrency(transaction.amount, transaction.currency)}<small>GST {formatCurrency(transaction.gst, transaction.currency)}</small></td>
            <td>{transaction.paymentStatus}</td>
            <td><time dateTime={transaction.transactionDate}>{new Date(transaction.transactionDate).toLocaleString("en-IN")}</time></td>
            <td><small>Order: {transaction.razorpayOrderId ?? "—"}</small><small>Payment: {transaction.razorpayPaymentId ?? "—"}</small></td>
            <td>{transaction.refundStatus.replaceAll("_", " ")}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </main>;
}
