import { adminHeaders, AdminSignInRequired } from './adminToken';
/** A workbook choice, with a value already read or confirmed when available. */
export type UploadChoice = { name: string; label: string; choices: string[]; detected?: string };
export type UploadAnswers = Record<string, string | Record<string, string>>;
export type UploadResult = { status: 'ready'; adminDatasetId: string } | { status: 'choices'; missing: UploadChoice[] };
export function interpretUploadResponse(status: number, body: unknown): UploadResult {
 const value = (body ?? {}) as { adminDatasetId?: string; reason?: string; missing?: UploadChoice[]; error?: string; message?: string };
 if (status === 401) throw new AdminSignInRequired();
 if (status === 422 && value.reason === 'upload_choices_required' && Array.isArray(value.missing)) return { status: 'choices', missing: value.missing };
 if (status >= 200 && status < 300 && typeof value.adminDatasetId === 'string') return { status: 'ready', adminDatasetId: value.adminDatasetId };
 throw new Error(value.error === 'lab_prepares' ? 'The lab prepares data for your client. Ask the lab to upload this workbook.' : value.message ?? `Upload failed (${status}).`);
}
export async function uploadDataset(file: File, choices: UploadAnswers = {}, workspace?: string, metadataFile?: File): Promise<UploadResult> {
 // The mock build: Team read the workbook; it opens as the mock's dataset under its new upload id (mock/dataset.ts).
 if (import.meta.env.VITE_API_MOCK === '1') return { status: 'ready', adminDatasetId: `upload-${crypto.randomUUID()}` };
 const { workspace: detectedWorkspace, ...answers } = choices;
 const form = new FormData(); form.append('file', file); form.append('choices', JSON.stringify(answers));
 const selectedWorkspace = workspace ?? (typeof detectedWorkspace === 'string' ? detectedWorkspace : undefined);
 if (selectedWorkspace) form.append('workspace', selectedWorkspace);
 if (metadataFile) form.append('metadataFile', metadataFile);
 const response = await fetch(`${import.meta.env.VITE_API_BASE ?? '/api/v1'}/datasets/upload`, { method: 'POST', headers: await adminHeaders(undefined, true), body: form });
 return interpretUploadResponse(response.status, await response.json());
}
/** The answers plus every choice the API read from its standard name that the user has not answered otherwise. */
export function withDetected(choices: UploadAnswers, missing: UploadChoice[]): UploadAnswers {
 const out = { ...choices };
 for (const m of missing) if (m.detected !== undefined && out[m.name] === undefined) out[m.name] = m.detected;
 return out;
}
/** Keep the choices already sent to the API so Change can reopen them after another round. */
export function mergeUploadChoices(previous: UploadChoice[], missing: UploadChoice[], answers: UploadAnswers): UploadChoice[] {
 const pending = new Set(missing.map(choice => choice.name));
 const confirmed = previous.flatMap(choice => {
  const answer = answers[choice.name];
  return typeof answer === 'string' && !pending.has(choice.name) ? [{ ...choice, detected: answer }] : [];
 });
 return [...confirmed, ...missing];
}
/** One line for what the API read: "We read: Data sheet …, Metadata sheet …, columns …"; null when it read nothing. */
export function uploadReadSummary(missing: UploadChoice[]): string | null {
 const read = missing.filter(m => m.detected !== undefined && m.name !== 'workspace');
 if (!read.length) return null;
 const parts: string[] = [], columns: string[] = [];
 for (const { name, label, detected: v } of read) {
  if (name === 'sheet') parts.push(`Data sheet ${v === '__all__' ? 'all sheets combined' : v}`);
  else if (name === 'metadataSheet') parts.push(v === '__none__' ? 'no metadata sheet' : `Metadata sheet ${v}`);
  else if (name === 'idColumn') columns.push(`${v} (sample ID)`);
  else if (v !== '__none__') columns.push(`${v} (${label.toLowerCase()})`);
 }
 if (columns.length) parts.push(`columns ${columns.join(', ')}`);
 return `We read: ${parts.length ? parts.join(', ') : 'no design columns'}.`;
}
/** Answer one choice. A worksheet or the identifier column decides what comes after it, so the later choices are read again. */
export function changeUploadChoice(choices: UploadAnswers, missing: UploadChoice[], name: string, value: string): { choices: UploadAnswers; missing: UploadChoice[] } {
 const i = missing.findIndex(m => m.name === name);
 if (i < 0 || name.startsWith('map')) return { choices: { ...choices, [name]: value }, missing };
 const later = new Set(missing.slice(i + 1).map(m => m.name));
 return { choices: { ...Object.fromEntries(Object.entries(choices).filter(([key]) => !later.has(key))), [name]: value }, missing: missing.slice(0, i + 1) };
}
