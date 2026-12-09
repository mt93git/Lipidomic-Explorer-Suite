// Two lab-only notes of the study page's behaviour block (docs/integration/behaviour-admin.md sections 3 and 7). Pure
// functions; the page's data come from data/behaviour-datasets.ts and data/atlas-behaviour.ts.
// - Atlas R8: for a released version, how many of its draws the Atlas now puts in another group than the version froze
//   (behaviour_draw.group against the status file's behaviour_token, matched on token and issue). Read only from a fresh
//   status file that has the behaviour tables (the status reader's freshness rule, lib/atlas-status.ts); otherwise
//   null and nothing is said. A released version is never edited: the lab builds a new one.
// - Atlas R7: the study's visits with an Atlas tube that a version does not carry, each with why (withdrawn request,
//   archived patient or client, excluded from the Atlas, or eligible since the version was built).
import { ATLAS_STATUS_MAX_AGE_MS, parseZonedInstant } from "./atlas-status";

// What the status file says now: per token whose issue matched, the group of an exported draw (null otherwise).
export type BehaviourGroupsFile =
  | { readable: false }
  | { readable: true; writtenAt: string | null; published: boolean; groups: Readonly<Record<string, string | null>> };

export function atlasGroupChanges(draws: readonly { token: string | null; group: string | null }[], file: BehaviourGroupsFile, now: Date): number | null {
  if (!file.readable || !file.published) return null;
  const written = parseZonedInstant(file.writtenAt);
  if (written === null || written > now.getTime() || now.getTime() - written > ATLAS_STATUS_MAX_AGE_MS) return null;
  return draws.filter(draw => {
    const current = draw.token !== null && Object.hasOwn(file.groups, draw.token) ? file.groups[draw.token] : null;
    return current !== draw.group;
  }).length;
}

export const groupChangeNote = (n: number | null) =>
  n ? `The Atlas group changed for ${n} draw${n === 1 ? "" : "s"} since this version; build a new version to carry it.` : null;

export type LeftOutVisit = { name: string; state: string; reason?: string | null; excluded: boolean };
export function leftOutReason(visit: LeftOutVisit): string {
  if (visit.state !== "expected") return visit.reason === "archived" ? "patient or client archived" : "Atlas request withdrawn";
  if (visit.excluded) return "excluded from the Atlas";
  return "eligible since this version was built; it will be in the next version";
}
