// W4c fixes (review ASTR1, 0080; round 2 ASTR14): what the client sees of a QC exclusion is a reason from the closed
// catalogue, never the lab's own words. The catalogue is the versioned contract packages/admin-ingest/qc-public-reasons.v1.json;
// its codes and labels come from @lipidomic/admin-ingest (the workbook writer takes codes only), so the Admin server, the
// writer, the database (is_qc_public_reason, 0080/0081) and Nexo's API (datasets.R) are each tested against that file.
// The lab's note (admin.exclusion.reason) stays in the Admin; admin.exclusion.public_reason holds the code. An exclusion
// recorded without a code (before 0080, or by an older caller) publishes "Other". Pure: no server imports.
import { isQcPublicLabel, isQcPublicReason, QC_PUBLIC_REASON_LABELS, QC_PUBLIC_REASONS, type QcPublicReason } from "@lipidomic/admin-ingest/qc-reasons";

export { isQcPublicLabel, isQcPublicReason, QC_PUBLIC_REASONS, type QcPublicReason };
export const qcPublicReasonLabels: Readonly<Record<QcPublicReason, string>> = QC_PUBLIC_REASON_LABELS;
// The code an exclusion publishes: its own, or "other" when it has none.
export const publicReasonOf = (value: string | null | undefined): QcPublicReason => (isQcPublicReason(value) ? value : "other");
export const publicReasonLabel = (value: string | null | undefined) => qcPublicReasonLabels[publicReasonOf(value)];

export const PUBLIC_REASON_REQUIRED = "Choose the reason the client sees from the list.";
export const NOTE_STAYS_IN_ADMIN = "The client sees the reason from the list, not this note: the note stays in the Admin.";
