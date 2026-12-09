import { listFinanceTransactions } from "@/lib/finance/transactions";

export async function GET(request: Request) {
  const rawPage = new URL(request.url).searchParams.get("page");
  const page = rawPage === null ? 1 : Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) {
    return Response.json({ error: "Page must be a positive integer." }, { status: 400 });
  }

  const result = await listFinanceTransactions(page);
  if ("error" in result) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
