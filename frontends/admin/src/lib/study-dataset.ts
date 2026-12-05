// Study datasets (0048): one workbook per follow-up study, published by versions from the released, current datasets of
// the study's orders, and opened by Nexo like an order dataset. Pure: the panel, the server action and both sides of the
// data seam (data/study-datasets.ts) share these rules; admin.publish_study_dataset checks them again.

// A released order dataset that a study version combines (or may combine).
export type OrderDatasetRef = { id: string; orderCode: string; version: number; releasedAt: string | null };
export type StudyDatasetStatus = "released" | "withdrawn";
// One published version: its sources by id (resolved to their orders for display), counts and who published it.
export type StudyDatasetVersion = {
  id: string; version: number; status: StudyDatasetStatus; releasedAt: string; releasedBy: string | null; sha256: string;
  sources: OrderDatasetRef[]; samples: number | null; lipids: number | null;
  // 0058: built with client pseudonyms (admin.dataset_privacy). false: published before them, so Nexo does not open it
  // for the client; absent (the demo's versions): built with them.
  pseudonymised?: boolean;
};
// What "Publish version N+1" would do: the sources it combines, the orders it adds, the orders whose newer dataset
// replaces the one in the latest version, and whether it may be published now (with the reason when not).
export type NextVersionPlan = {
  version: number; sources: OrderDatasetRef[]; adds: OrderDatasetRef[]; updates: { from: OrderDatasetRef; to: OrderDatasetRef }[];
  enabled: boolean; reason: string;
};

const byOrder = (a: OrderDatasetRef, b: OrderDatasetRef) => a.orderCode.localeCompare(b.orderCode) || a.version - b.version;
export const sourceLabel = (source: Pick<OrderDatasetRef, "orderCode" | "version">) => `${source.orderCode} v${source.version}`;
const list = (items: string[]) => items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

// The latest version still released (a withdrawn one is history, not the base of the next).
export const latestReleased = (versions: StudyDatasetVersion[]) =>
  [...versions].filter(item => item.status === "released").sort((a, b) => b.version - a.version)[0] ?? null;

// current: the study's released, current order datasets (one per order). Publishing is enabled only when one of them is
// not in the latest released version, and refused when an order of that version has no released dataset any more (a
// version only adds orders).
export function planNextVersion(current: OrderDatasetRef[], versions: StudyDatasetVersion[]): NextVersionPlan {
  const version = versions.reduce((max, item) => Math.max(max, item.version), 0) + 1;
  const sources = [...current].sort(byOrder);
  const latest = latestReleased(versions);
  const inLatest = new Set(latest?.sources.map(source => source.id) ?? []);
  const fresh = sources.filter(source => !inLatest.has(source.id));
  const previous = new Map((latest?.sources ?? []).map(source => [source.orderCode, source]));
  const adds = fresh.filter(source => !previous.has(source.orderCode));
  const updates = fresh.filter(source => previous.has(source.orderCode)).map(to => ({ from: previous.get(to.orderCode)!, to }));
  const dropped = [...previous.keys()].filter(code => !sources.some(source => source.orderCode === code)).sort();
  const base = { version, sources, adds, updates };
  if (!sources.length) return { ...base, enabled: false, reason: "No order of this study has a released dataset yet." };
  if (dropped.length) {
    return { ...base, enabled: false, reason: `v${latest!.version} holds ${list(dropped)}, which ${dropped.length === 1 ? "has" : "have"} no released dataset now; a version only adds orders. Release ${dropped.length === 1 ? "it" : "them"} again first.` };
  }
  if (!fresh.length && latest?.pseudonymised === false) {
    return { ...base, enabled: true, reason: `v${version} publishes the order datasets of v${latest.version} again with client pseudonyms (PX-01, PX-02 ...): v${latest.version} was built before them, so the client does not open it.` };
  }
  if (!fresh.length) return { ...base, enabled: false, reason: `Nothing new since v${latest!.version}: every released order dataset of this study is in it.` };
  const parts = [
    ...(adds.length ? [`adds ${list(adds.map(sourceLabel))}`] : []),
    ...(updates.length ? [`replaces ${list(updates.map(item => `${sourceLabel(item.from)} with ${sourceLabel(item.to)}`))}`] : []),
  ];
  const what = parts.join(" and ");
  return { ...base, enabled: true, reason: latest ? `v${version} ${what}; it keeps every sample of v${latest.version}.` : `v${version} ${what}.` };
}

// admin.study_dataset_path (0048): <client_id>/<study code>/study-datasets/<sha256>/study-dataset-v<N>.xlsx in admin-files.
export const studyDatasetPath = (clientId: string, studyCode: string, sha256: string, version: number) =>
  `${clientId}/${studyCode}/study-datasets/${sha256}/study-dataset-v${version}.xlsx`;

// The TimePoint Nexo reads: "D<day>" (D0, D7, D-3); empty when the sample has no visit or its day is pending.
export const timePointOf = (day: number | null | undefined) => day === null || day === undefined ? "" : `D${day}`;

