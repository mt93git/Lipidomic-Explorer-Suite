/**
 * Round-2 review ASTR1/ASTR14: the closed catalogue of reasons a client may see for a sample the lab excluded at quality
 * control, version 1 of the contract packages/admin-ingest/qc-public-reasons.v1.json (test/qc-reasons.test.ts holds this
 * list to it; Admin's database, Nexo's API and Nexo's Prepare are tested against the same file). Codes are what Admin
 * stores (exclusion.public_reason); labels are what the workbook carries (Metadata qc_exclusion_reason). The lab's own
 * words never reach a workbook: the writer takes codes only.
 */
export const QC_REASON_CATALOGUE_VERSION = 1;
export const QC_PUBLIC_REASONS = ['failed_qc', 'injection_failed', 'haemolysed', 'insufficient_material', 'other'] as const;
export type QcPublicReason = (typeof QC_PUBLIC_REASONS)[number];
export const QC_PUBLIC_REASON_LABELS: Readonly<Record<QcPublicReason, string>> = {
  failed_qc: 'Failed quality control', injection_failed: 'Injection failed', haemolysed: 'Haemolysed sample',
  insufficient_material: 'Insufficient material', other: 'Other',
};
export const isQcPublicReason = (value: unknown): value is QcPublicReason => (QC_PUBLIC_REASONS as readonly unknown[]).includes(value);
export const isQcPublicLabel = (value: unknown): boolean => Object.values(QC_PUBLIC_REASON_LABELS).includes(value as string);
