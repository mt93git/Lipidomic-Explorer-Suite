import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { ClinicalImport } from "@/components/clinical-import";
import { PATIENT_FIELD_NAMES } from "@/lib/clinical-sheet";
import { clinicalSnapshot } from "@/lib/data/clinical-import";
import { syncStudyCode } from "@/lib/data/clinical-sync";
import { requireWorkspace } from "@/lib/session";
import { applyClinicalAction, previewClinicalAction } from "./actions";

export const metadata: Metadata = { title: "Clinical workbook" };

// The clinical workbook of a follow-up study (0045): preview what it changes, then Apply. The study page links here.
export default async function ClinicalWorkbookPage({ params }: { params: Promise<{ code: string }> }) {
  await requireWorkspace("staff");
  const { code } = await params;
  const snapshot = await clinicalSnapshot(code);
  if (!snapshot) notFound();
  const complete = snapshot.stored.filter(patient => patient.complete).length;
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Studies / <Link href={`/studies/${snapshot.study.code}`}>{snapshot.study.code}</Link> / Clinical workbook</div>
        <h1>Clinical workbook</h1>
        <p>The hospital&apos;s workbook fills each patient&apos;s clinical fields and gives visits received with Day pending their day. Only the approved fields are read: {Object.values(PATIENT_FIELD_NAMES).join(", ").toLowerCase()}, and per draw its day and collection time. ED, collection and discharge dates are only used to count days and are never kept; every other column is never read.</p>
      </div>
      <Link className="button secondary" href={`/studies/${snapshot.study.code}`}>← Back to {snapshot.study.code}</Link>
    </div>
    <section className="panel" aria-labelledby="clinical-title">
      <div className="eyebrow">{snapshot.study.title} · {complete} of {snapshot.stored.length} patients complete · {snapshot.pending.length} visits with day pending</div>
      <h2 id="clinical-title">Preview, then apply</h2>
      <ClinicalImport study={snapshot.study.code} synced={syncStudyCode() === snapshot.study.code} preview={previewClinicalAction} apply={applyClinicalAction} />
    </section>
  </>;
}
