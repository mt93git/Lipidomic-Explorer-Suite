// Release logic shared by the screens, the server actions and both sides of the data seam.
// Pure: no React, no server imports. The database rules it mirrors are db/admin/migrations/0005..0007.
import type { SampleMetadata } from "@lipidomic/admin-ingest";
import type { View } from "./models";

// admin.signature.role
export type SignerRole = "prepared" | "reviewed" | "approved";
export const signerRoles: readonly SignerRole[] = ["prepared", "reviewed", "approved"];
export const signerRoleLabels: Record<SignerRole, string> = { prepared: "Prepared", reviewed: "Reviewed", approved: "Approved" };

// admin.dataset.status
export type DatasetStatus = "built" | "released" | "superseded" | "withdrawn";
export const datasetStatusLabels: Record<DatasetStatus, string> = { built: "Built", released: "Released", superseded: "Superseded", withdrawn: "Withdrawn" };

// admin.lab_staff.role; owner, admin and operator are lab staff, a member is not.
export type LabRole = "owner" | "admin" | "operator" | "member";
export const labRoleLabels: Record<LabRole, string> = { owner: "Owner", admin: "Admin", operator: "Operator", member: "Member" };
export type LabPerson = { userId: string; name: string; role: LabRole };
const staffRoles: readonly LabRole[] = ["owner", "admin", "operator"];
export const isLabStaff = (person: LabPerson | null | undefined): person is LabPerson => !!person && staffRoles.includes(person.role);

// admin.release_policy: the current row, or the default when the lab never set one.
export type ReleasePolicy = { eligibleSigners: string[]; requiredSignatures: number; setBy: string | null; setAt: string | null };
export const defaultPolicy: ReleasePolicy = { eligibleSigners: [], requiredSignatures: 2, setBy: null, setAt: null };

// admin.is_release_signer: no list = any lab owner or admin; a list = the people on it who are still lab staff.
export function isEligibleSigner(policy: Pick<ReleasePolicy, "eligibleSigners">, person: LabPerson | null | undefined): boolean {
  if (!person) return false;
  if (!policy.eligibleSigners.length) return person.role === "owner" || person.role === "admin";
  return policy.eligibleSigners.includes(person.userId) && isLabStaff(person);
}

export type SignatureLike = { userId: string };
export type ReleaseProgress = { counted: number; required: number; missing: number; met: boolean };

// admin.release_dataset counts distinct live signers eligible under the current policy. A signer who left the
// lab is not in `people` any more and does not count; the signature stays as evidence.
export function releaseProgress(policy: ReleasePolicy, signatures: SignatureLike[], people: LabPerson[]): ReleaseProgress {
  const counted = new Set(signatures.filter(signature => isEligibleSigner(policy, people.find(person => person.userId === signature.userId))).map(s => s.userId)).size;
  const required = policy.requiredSignatures;
  return { counted, required, missing: Math.max(0, required - counted), met: counted >= required };
}

// The one thing a person can do on a dataset version, for the page's "Your turn" card: sign, release, or nothing
// with the reason. Built from the same rules the server actions enforce; the actions stay the authority.
export type PersonTurn = { action: "sign" | "release"; reason: string } | { action: "none"; reason: string };
export function personTurn({ status, policy, signatures, people, person }:
  { status: DatasetStatus; policy: ReleasePolicy; signatures: SignatureLike[]; people: LabPerson[]; person: LabPerson | null | undefined }): PersonTurn {
  if (status === "released") return { action: "none", reason: "Released. Nothing left to sign; use Withdraw only if this version must be pulled." };
  if (status === "superseded") return { action: "none", reason: "Superseded by a newer version. Nothing left to sign or release." };
  if (status === "withdrawn") return { action: "none", reason: "Withdrawn. Nothing left to sign or release." };
  const progress = releaseProgress(policy, signatures, people);
  if (!isEligibleSigner(policy, person)) return { action: "none", reason: progress.met ? "Only an eligible signer may release." : "You are not an eligible signer under the current policy." };
  if (progress.met) return { action: "release", reason: `The policy count is met (${progress.counted} of ${progress.required}).` };
  if (signatures.some(signature => signature.userId === person?.userId)) {
    const waiting = progress.missing === 1 ? (progress.required === 2 ? "a second signer" : "one more signer") : `${progress.missing} more signers`;
    return { action: "none", reason: `You already signed. Waiting for ${waiting}.` };
  }
  return { action: "sign", reason: "You are eligible under the current policy. Signing freezes the three digests of the manifest." };
}

// A3-14 (revisión u20): de quién es el turno en una versión, una sola regla para su página y para la cuenta junto a
// Release en el menú. Una versión construida y archivada (descartada) no es turno de nadie. En vivo actúa quien entra
// (me); en el demo (demoActors) firma cualquier persona de ejemplo pendiente y libera la última que firmó (o la primera
// que puede). pending: quienes aún firman, para la lista; signers: quienes pueden firmar ahora; releaser: quien actúa
// en el demo al liberar o retirar.
export type VersionTurn = { progress: ReleaseProgress; turn: PersonTurn; pending: LabPerson[]; signers: LabPerson[]; releaser: LabPerson | undefined };
export function versionTurn({ status, archivedAt, policy, signatures, people, me, demoActors }: {
  status: DatasetStatus; archivedAt?: string | null; policy: ReleasePolicy; signatures: SignatureLike[]; people: LabPerson[]; me: LabPerson | null; demoActors: LabPerson[] | null;
}): VersionTurn {
  const progress = releaseProgress(policy, signatures, people);
  const eligible = (person: LabPerson | undefined) => isEligibleSigner(policy, person);
  const lastSigner = [...signatures].reverse().map(item => demoActors?.find(person => person.userId === item.userId)).find(eligible);
  const releaser = lastSigner ?? demoActors?.find(eligible) ?? demoActors?.[0];
  if (status === "built" && archivedAt) return { progress, turn: { action: "none", reason: "Discarded. Nothing left to sign or release." }, pending: [], signers: [], releaser };
  const pending = status === "built" && !progress.met ? pendingSigners(policy, signatures, people) : [];
  const demoPending = demoActors ? pendingSigners(policy, signatures, demoActors) : [];
  const turn = personTurn({ status, policy, signatures, people, person: demoActors ? (progress.met ? releaser : demoPending[0] ?? releaser) : me });
  const signers = turn.action !== "sign" ? [] : demoActors ? demoPending : me ? [me] : [];
  return { progress, turn, pending, signers, releaser };
}

// ---------------------------------------------------------------- the release page's wording

const ordinal = (n: number) => {
  const tens = n % 100, ones = n % 10;
  return `${n}${tens >= 11 && tens <= 13 ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th"}`;
};
// The Release button's text: what is still missing, or "Release dataset" when the person looking may release.
export function releaseButtonLabel(progress: ReleaseProgress, action: PersonTurn["action"]): string {
  if (!progress.met) {
    if (progress.counted === 0) return `Release (needs ${progress.required} signature${progress.required === 1 ? "" : "s"})`;
    return progress.missing === 1 ? `Release (needs ${ordinal(progress.counted + 1)} signature)` : `Release (needs ${progress.missing} more signatures)`;
  }
  return action === "release" ? "Release dataset" : "Release (needs an eligible signer)";
}

// Where the version goes: the client's Nexo project (named like release_dataset names it: order code and title).
export function releaseDestination(dataset: { clientName: string; orderCode: string; orderTitle: string; projectName: string | null; status: DatasetStatus }): string {
  const project = dataset.projectName ?? `${dataset.orderCode}${dataset.orderTitle.trim() ? ` ${dataset.orderTitle.trim()}` : ""}`;
  const verb = { built: "Goes to", released: "Released to", withdrawn: "Withdrawn from", superseded: "Superseded in" }[dataset.status];
  return `${verb} ${dataset.clientName}'s Nexo project "${project}"`;
}

// Who can still sign: the people eligible under the policy who have not signed this version.
export function pendingSigners(policy: ReleasePolicy, signatures: SignatureLike[], people: LabPerson[]): LabPerson[] {
  const signed = new Set(signatures.map(signature => signature.userId));
  return people.filter(person => isEligibleSigner(policy, person) && !signed.has(person.userId));
}

const numberWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
// The rule under the signatures: different signers, releasing locks the version, a change is a new version.
export function signersRule(required: number, version: number): string {
  const who = required === 1 ? "One signature is needed." : `The ${numberWords[required] ?? required} signers must be different people.`;
  return `${who} Releasing locks v${version}; any change becomes v${version + 1} and v${version} stays downloadable.`;
}

// admin.set_release_policy's checks, worded for the Owner; null when the policy can be saved.
export function policyProblem(eligible: string[], required: number, staff: LabPerson[]): string | null {
  if (!Number.isInteger(required) || required < 2) return "A release needs at least 2 signatures.";
  const outsiders = eligible.filter(id => !isLabStaff(staff.find(person => person.userId === id)));
  if (outsiders.length) return "Eligible signers must be lab staff (Owner, Admin or Operator).";
  if (eligible.length && eligible.length < required) return `Fewer eligible signers (${eligible.length}) than required signatures (${required}). Add people or lower the count.`;
  return null;
}

// ---------------------------------------------------------------- where the files live

// Admin's bucket admin-files: each file of a build sits under the order at its own digest,
// <client_id>/<order_code>/datasets/<sha256>/<name>.xlsx, so a path never names other bytes than the manifest's.
// admin.build_dataset checks the combined workbook's path (0008); the other two follow from the recorded digests.
export type DatasetDigests = { full: string; analysis: string; companion: string };
export function datasetPaths(clientId: string, orderCode: string, digests: DatasetDigests) {
  const root = `${clientId}/${orderCode}/datasets`;
  return { full: `${root}/${digests.full}/dataset-v1.xlsx`, analysis: `${root}/${digests.analysis}/analysis.xlsx`, companion: `${root}/${digests.companion}/companion.xlsx` };
}


// Who sees Open in Nexo (docs/integration/admin-identity.md): lab staff always; client members only when
// NEXT_PUBLIC_NEXO_CLIENT_ACCESS=1. It stays unset in production until Nexo's own store (checkpoints, project library)
// is scoped per client; Nexo then checks the signed-in user against admin.nexo_dataset_for_caller (0010).
export function mayOpenInNexo(view: View, clientAccess: string | undefined = process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS): boolean {
  return view === "staff" || clientAccess?.trim() === "1";
}

// Open in Nexo (docs/integration/admin-nexo-open.md): <NEXT_PUBLIC_NEXO_URL>/?dataset=<admin.dataset.id>. Nexo reads
// the dataset itself through admin.nexo_dataset (0009), which answers only for a released, unarchived dataset. Shown
// only to whom mayOpenInNexo allows, and only on that same kind of dataset: built, withdrawn and superseded versions
// get no link.
export type NexoTarget = { id: string; status: DatasetStatus; archivedAt?: string | null };
export function nexoDatasetLink(base: string | undefined, dataset: NexoTarget | null | undefined, allowed: boolean): string | null {
  const root = (base ?? "").trim().replace(/\/+$/, "");
  if (!root || !allowed || !dataset || dataset.status !== "released" || dataset.archivedAt) return null;
  return `${root}/?dataset=${encodeURIComponent(dataset.id)}`;
}

// A3-17, revisión u21 (hallazgo 4): Open in Nexo para la gente de un cliente, una sola regla para el portal del cliente y
// para Release (el aviso y la copia del libro de análisis): la URL de Nexo, la puerta del entorno para clientes
// (mayOpenInNexo) y el interruptor del lab para ese cliente (decisión 1).
export function clientNexoLink(datasetId: string | null | undefined, nexoAccess: boolean, base: string | undefined = process.env.NEXT_PUBLIC_NEXO_URL): string | null {
  return datasetId ? nexoDatasetLink(base, { id: datasetId, status: "released" }, mayOpenInNexo("client") && nexoAccess) : null;
}

// Sample sync risks W4d (F1): a client whose members do not prepare datasets in Nexo (members_prepare off, 0024) can
// open a released version only once the lab has prepared it there (Nexo Collab answers 403 lab_prepares before that).
// Whether the lab already did lives in Nexo Collab's own store, not in Admin, so the task shows while the switch is off.
// The link: the same Open in Nexo address, for a client that may open Nexo at all (clientNexoLink); otherwise null.
export const labPrepareTask = "Prepare in Nexo before the client opens it";
export type NexoSwitches = { nexoAccess: boolean; membersPrepare: boolean };
// W4d review ASTR4: what the Release page says about the client's access, from both switches read once: open (its
// members prepare), lab (the lab prepares first), or unverified (the switches could not be read, or say no Nexo
// although the portal's rule said yes a moment before). Never access by default.
export type NexoAccessState = "open" | "lab" | "unverified";
export function nexoAccessState(switches: NexoSwitches | null | undefined): NexoAccessState {
  return !switches?.nexoAccess ? "unverified" : switches.membersPrepare ? "open" : "lab";
}
export const nexoAccessSentence: Record<NexoAccessState, string> = {
  open: "the client can open it in Nexo.",
  lab: "the client can open it in Nexo once the lab has prepared it there.",
  unverified: "whether the client can open it in Nexo could not be verified.",
};
export function labPrepareLink(datasetId: string | null | undefined, switches: NexoSwitches | null | undefined, base: string | undefined = process.env.NEXT_PUBLIC_NEXO_URL): string | null {
  return switches && !switches.membersPrepare ? clientNexoLink(datasetId, switches.nexoAccess, base) : null;
}

// A3-17, revisión u21 (hallazgo 5): la versión vigente de un pedido, la misma en Files, en la ficha del pedido del lab y en
// la del cliente: la publicada y no archivada de número más alto (antes de marcar la anterior como superseded puede haber
// dos publicadas a la vez), sea cual sea el orden en que lleguen las filas.
type VersionRow = { version: number; status: string; archived_at?: string | null; archivedAt?: string | null };
export function currentReleased<T extends VersionRow>(datasets: readonly T[] | null | undefined): T | undefined {
  return (datasets ?? []).filter(item => item.status === "released" && !item.archived_at && !item.archivedAt).sort((a, b) => b.version - a.version)[0];
}

// ---------------------------------------------------------------- SCIEX sample names → the registry

export type RegistryEntry = { code: string; full_name: string; group1_term: string | null; group2_term: string | null; replicate_term: string | null; patient_term: string | null; time_point_term: string | null };
export type HeaderMode = "fullName" | "sampleName";
// sampleCodes: the immutable sample code each matched injection was paired with (third review of 2026-12-05, finding
// 4), written into the dataset's Provenance (sample_codes) so a study pairs by it, never by a FullName edited since.
export type SampleCodeRecord = { sampleName: string; sampleCode: string };
export type SampleMatch = { metadata: SampleMetadata[]; matched: number; headerMode: HeaderMode; unmatched: string[]; sampleCodes: SampleCodeRecord[] };

// A SCIEX Unknown injection is a registered sample when its name is the sample code, an injection name ending in the
// sample code (B2026-031_017_ORD041-S037), or the FullName. The immutable sample code pairs first; a FullName (which
// the client writes and may repeat or reuse) only when no code pairs and exactly one sample has it; anything that
// could be two samples pairs none (second review of 2026-12-05, finding 4), never the first of several. Abundance
// headers become FullNames only when every sample matched; otherwise the SCIEX names stay and the matched metadata is
// still written. `unmatched` lists the injections that are not a sample of the registry given (see ownSamplesProblem).
// W4c review ASTR5: pinned, the pairs fixed when the TXT was reviewed (samplePairsOf, the results summary's samplePairs):
// a pinned injection is its pinned sample (by its immutable code) and nothing else, and an injection not pinned then
// pairs by its code only, never by a FullName, which the client may change or swap after the TXT was accepted.
export function registryEntryFor<T extends RegistryEntry>(name: string, registry: T[], pinned?: ReadonlyMap<string, string> | null): T | undefined {
  if (pinned?.has(name)) return registry.find(sample => sample.code === pinned.get(name));
  const exact = registry.find(sample => sample.code === name);
  if (exact) return exact;
  const one = (found: T[]) => found.length === 1 ? found[0] : undefined;
  const byCode = registry.filter(sample => name.endsWith(`_${sample.code}`));
  if (byCode.length) return one(byCode);
  if (pinned) return undefined;
  return one(registry.filter(sample => sample.full_name === name));
}

// ASTR5: the sample each Unknown injection of a TXT pairs with when the TXT is reviewed (by the rule above, a FullName
// included), kept with the review and the accepted file (summary samplePairs) so a build pairs exactly so.
export type SamplePair = { sampleName: string; sampleCode: string };
export const samplePairsOf = (sciexNames: string[], registry: RegistryEntry[]): SamplePair[] =>
  sciexNames.flatMap(name => { const entry = registryEntryFor(name, registry); return entry ? [{ sampleName: name, sampleCode: entry.code }] : []; });
// The pinned pairs of an accepted file's summary; null for a file accepted before they were kept (paired as before).
export function pinnedPairs(summary: unknown): Map<string, string> | null {
  const pairs = (summary as { samplePairs?: unknown } | null | undefined)?.samplePairs;
  if (!Array.isArray(pairs)) return null;
  return new Map(pairs.flatMap(item => item && typeof item.sampleName === "string" && typeof item.sampleCode === "string" ? [[item.sampleName, item.sampleCode] as const] : []));
}

export function matchSamples(sciexNames: string[], registry: RegistryEntry[], pinned?: ReadonlyMap<string, string> | null): SampleMatch {
  const metadata: SampleMetadata[] = [];
  const unmatched: string[] = [];
  const sampleCodes: SampleCodeRecord[] = [];
  for (const name of sciexNames) {
    const entry = registryEntryFor(name, registry, pinned);
    if (!entry) { unmatched.push(name); continue; }
    sampleCodes.push({ sampleName: name, sampleCode: entry.code });
    metadata.push({
      sampleName: name, FullName: entry.full_name, Group1Term: entry.group1_term, Group2Term: entry.group2_term,
      ReplicateTerm: entry.replicate_term, PatientTerm: entry.patient_term, TimePointTerm: entry.time_point_term,
    });
  }
  const matched = metadata.length;
  return { metadata, matched, headerMode: sciexNames.length && matched === sciexNames.length ? "fullName" : "sampleName", unmatched, sampleCodes };
}

// The analysis file goes to the order's client: every Unknown injection of the accepted TXT must be a registered
// sample of that order (a shared batch carries other clients' samples; blanks and QC are not Unknown and stay in
// QC_Injections). Null when the build may go ahead; otherwise the refusal, naming the first few injections.
export function ownSamplesProblem(orderCode: string, match: Pick<SampleMatch, "unmatched">): string | null {
  const { unmatched } = match;
  if (!unmatched.length) return null;
  const shown = unmatched.slice(0, 5).join(", ") + (unmatched.length > 5 ? ` and ${unmatched.length - 5} more` : "");
  const what = unmatched.length === 1 ? "1 Unknown injection is not a registered sample" : `${unmatched.length} Unknown injections are not registered samples`;
  return `${what} of ${orderCode}: ${shown}. Only this order's samples may reach its files; nothing was built. Register them, or export a results file holding only this order's samples.`;
}

export function describeHeaders(headerMode: HeaderMode, matched: number, total: number): string {
  return headerMode === "fullName"
    ? `FullName from the registry (${matched} of ${total} samples matched)`
    : `SCIEX sample names (${matched} of ${total} samples matched to the registry)`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
