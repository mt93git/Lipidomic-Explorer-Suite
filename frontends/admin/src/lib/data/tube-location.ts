import "server-only";
import { catalogView, initialDemoFreezers } from "../freezers";
import type { TubeLocation } from "../tube-location";
import { readDemoFreezers } from "./demo-store";
import type { adminDb } from "./study-intake";

// Where received tubes are (0082, risk 15). Live: the live rows of admin.visit_box_position (lab staff only, RLS) with
// their box's freezer (admin.storage_box_location, 0041) and its name. A read that fails leaves the places out (null):
// the place is extra information on Receive a tube and the patient page, never a reason to fail them.
type Db = Awaited<ReturnType<typeof adminDb>>;
type PlaceRow = { visit_id: string; box: string; position: string };
type BoxRow = { box: string; freezer_id: string | null };
type FreezerRow = { id: string; name: string };

export async function readTubeLocations(db: Db, visitIds: readonly string[]): Promise<Map<string, TubeLocation> | null> {
  if (!visitIds.length) return new Map();
  try {
    const places = await db.from("visit_box_position").select("visit_id, box, position").in("visit_id", [...visitIds]).is("archived_at", null);
    if (places.error) return null;
    const rows = (places.data ?? []) as PlaceRow[];
    if (!rows.length) return new Map();
    const boxes = await db.from("storage_box_location").select("box, freezer_id").in("box", [...new Set(rows.map(row => row.box))]);
    if (boxes.error) return null;
    const boxRows = (boxes.data ?? []) as BoxRow[];
    const freezerIds = [...new Set(boxRows.flatMap(row => row.freezer_id ? [row.freezer_id] : []))];
    const freezers = freezerIds.length ? await db.from("freezer").select("id, name").in("id", freezerIds) : { data: [], error: null };
    if (freezers.error) return null;
    const names = new Map(((freezers.data ?? []) as FreezerRow[]).map(row => [row.id, row.name]));
    return new Map(rows.map(row => {
      const freezerId = boxRows.find(box => box.box === row.box)?.freezer_id ?? "";
      return [row.visit_id, { freezerId, freezerName: names.get(freezerId) ?? null, box: row.box, position: row.position }];
    }));
  } catch {
    return null;
  }
}

// The demo's live freezers (this browser's catalog), for the demo's version of the writes.
export async function demoFreezerList(): Promise<{ id: string; name: string }[]> {
  return catalogView((await readDemoFreezers()) ?? initialDemoFreezers()).freezers.map(item => ({ id: item.id, name: item.name }));
}
