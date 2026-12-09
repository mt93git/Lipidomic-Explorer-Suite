import type { Metadata } from "next";
import { requireWorkspace } from "@/lib/session";
import { currentResultReview, listResultOrders } from "@/lib/data/results";
import { ResultsForm } from "./results-form";

export const metadata: Metadata = { title: "Ingest results" };

// Accept a SCIEX OS export for an order: parse, review the checks, accept. The order moves to Processed and the
// dataset is built from the accepted file in Release. The heading lives in the form: it names the order once parsed.
// Opening the page runs the cleanup of old reviews (in listResultOrders) and reopens this person's pending review (0073,
// ASTR10 and ASTR11). The pending review is read after the cleanup, which may have expired it.
export default async function IngestResultsPage() {
  await requireWorkspace("staff");
  const orders = await listResultOrders();
  const review = await currentResultReview();
  return <ResultsForm orders={orders} initialReview={review ?? undefined} />;
}
