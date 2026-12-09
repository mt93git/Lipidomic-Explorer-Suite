"use server";

import { clearVisitLocation, setVisitLocation } from "@/lib/data/studies";
import { readLocation, LOCATION_NEEDED } from "@/lib/tube-location";
import { reasonProblem } from "@/lib/visit-fix";
import { visitAction, type VisitState } from "./visit-action";

// "Where it is" on the tube (0082, risk 15): a freezer of the list, a box and a position (admin.set_visit_location), or
// the tube taken out of its box with a reason (admin.clear_visit_location). Checked here and again by the database,
// which refuses a taken position, an archived freezer and a box kept in another freezer.
export async function setTubeLocationAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const read = readLocation({ freezerId: form.get("freezer"), box: form.get("box"), position: form.get("position") });
  if (!read.ok) return { error: read.error };
  if (!read.location) return { error: LOCATION_NEEDED };
  const place = read.location;
  return visitAction(form, (client, patient, visit) => setVisitLocation(client, patient, visit, place));
}

export async function clearTubeLocationAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const reason = String(form.get("reason") ?? "");
  const problem = reasonProblem(reason);
  if (problem) return { error: problem };
  return visitAction(form, (client, patient, visit) => clearVisitLocation(client, patient, visit, reason));
}
