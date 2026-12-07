import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTubeLabel } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";
import { tubeLabelText } from "./label-layout";
import { LabelSheet } from "./label-sheet";

export const metadata: Metadata = { title: "Print label" };
type Props = { searchParams: Promise<{ visit?: string | string[] }> };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

// Print label (asked for by the people receiving tubes; project owner, 2026-12-04): one tube's label for the browser's
// print dialog, opened in a new tab from Receive a tube's "Tube recorded" and from each tube of the patient page. The
// tube is named by its visit id and read with the patient page's guard and reads (lab staff only; an unknown or archived
// visit, an archived patient's or another client's is not found). The label carries the code as it is typed back into
// Receive a tube, the reception date and the client's code: never the patient's name, a clinical field, a comment or
// the Atlas token. No printer software and no barcode: the app has no barcode generator.
export default async function TubeLabelPage({ searchParams }: Props) {
  const session = await requireWorkspace("staff");
  const visit = one((await searchParams).visit).trim();
  const label = visit ? await getTubeLabel(session.clients, visit) : null;
  if (!label) notFound();
  return <LabelSheet code={tubeLabelText(label.patient, label.day, label.conditions)} receivedOn={label.receivedOn} clientCode={label.clientCode} />;
}
