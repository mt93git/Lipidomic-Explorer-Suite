// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildBehaviourWorkbook, MAX_BYTES, MEASURES, type BehaviourBridge, type BehaviourSnapshot, type BridgeValue } from "@/lib/behaviour-dataset-build";

// G5.9 (P3ASTRA-15): the build of the largest workbook the contract allows (1,000 samples at the cap of 400 cells, the 27
// measures filled) stays within 1.5 GiB resident. Synthetic input only. It takes about a minute, so it runs on demand:
//   BEHAVIOUR_MEMORY=1 npx vitest run tests/behaviour-dataset-memory.test.ts
// and prints the peak resident size it saw (sampled every 20 ms, the vitest worker included).
const FIXTURE = fileURLToPath(new URL("../../../tests/fixtures/behaviour-dataset-v1/bridge-input.json", import.meta.url));
const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ23456789";
const LIMIT = 1.5 * 1024 ** 3;

export function largestInput(samples = 1000): { admin: BehaviourSnapshot; bridge: BehaviourBridge; now: Date } {
  const f = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const rs = f.bridge.registry_status, ex = f.bridge.behaviour_export;
  const written = rs.meta.rows[0][rs.meta.columns.indexOf("written_at")] as string;
  const revision = rs.meta.rows[0][rs.meta.columns.indexOf("registry_revision")] as number;
  const missing: string[] = JSON.parse(ex.meta.rows[0][ex.meta.columns.indexOf("missing_measures")]);
  const token = (i: number) => `T-${[0, 1, 2, 3, 4].map(k => ALPHABET[Math.floor(i / ALPHABET.length ** k) % ALPHABET.length]).join("")}`;
  const uuid = (i: number, kind: number) => `00000000-0000-4000-8${kind}00-${String(i).padStart(12, "0")}`;
  const admin: BehaviourSnapshot = { study_code: "STD900", behaviour_version: 1, registry_revision: revision, patients: [], visits: [], client_terms: [], known_tokens: [] };
  const status: BridgeValue[][] = [], tokens: BridgeValue[][] = [], behaviours: BridgeValue[][] = [], transitions: BridgeValue[][] = [], cells: BridgeValue[][] = [];
  for (let i = 0; i < samples; i++) {
    const t = token(i), issue = uuid(i, 1);
    admin.patients.push({ patient_id: uuid(i, 2), pseudonym: `PX-${String(i + 1).padStart(2, "0")}`, code: `SYN-${i + 1}` });
    admin.visits.push({ visit_id: uuid(i, 3), patient_id: uuid(i, 2), day: 0, received_on: "2099-06-01", tube_token: t, tube_issue: issue, relation: "order", state: "expected", excluded: false, conditions: [] });
    admin.known_tokens!.push(t);
    status.push([t, issue, 1, 1, 1, 0, 0, 0, 0]);
    tokens.push([t, issue, "exported", "Septic shock", 1, 1]);
    behaviours.push([t, issue, "Control", 200, 200, 200, 200, 200, 1000, 1, 1, 12, "ok"]);
    for (const from of ["B1", "B2", "B3", "B4", "B5"]) for (const to of ["B1", "B2", "B3", "B4", "B5"]) transitions.push([t, issue, "Control", from, to, 7]);
    for (let s = 1; s <= 400; s++) {
      const v = (k: number) => Number((((i * 400 + s) * 7919 + k * 104729) % 1000003 / 997.13 + 0.001).toPrecision(4));
      cells.push([t, issue, "Control", s, `B${((s - 1) % 5) + 1}`, Number((v(1) / 50 - 10).toFixed(3)), Number((v(2) / 50 - 10).toFixed(3)),
        ...MEASURES.map((m, k) => (missing.includes(m) ? null : v(k + 3)))]);
    }
  }
  rs.tube_status.rows = status; rs.behaviour_token.rows = tokens; rs.tube_behaviour.rows = behaviours; rs.behaviour_loss.rows = [];
  ex.transitions.rows = transitions; ex.cells.rows = cells;
  return { admin, bridge: f.bridge, now: new Date(Date.parse(written) + 5 * 60_000) };
}

describe.runIf(process.env.BEHAVIOUR_MEMORY === "1")("the largest allowed build (G5.9)", () => {
  it("1,000 samples at the cap: built, under 80 MiB, within 1.5 GiB resident", async () => {
    let peak = process.memoryUsage().rss;
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
    const startRss = process.memoryUsage().rss;
    const input = largestInput();
    const inputRss = process.memoryUsage().rss;
    const started = Date.now();
    const built = await buildBehaviourWorkbook(input);
    clearInterval(timer);
    peak = Math.max(peak, process.memoryUsage().rss);
    const mib = (n: number) => `${(n / 1024 ** 2).toFixed(0)} MiB`;
    console.log(`samples ${built.samples}, cells ${built.cells}, bytes ${mib(built.sizeBytes)}, ${((Date.now() - started) / 1000).toFixed(1)} s; rss at start ${mib(startRss)}, after input ${mib(inputRss)}, peak ${mib(peak)}`);
    expect(built.blockers).toEqual([]);
    expect([built.samples, built.cells]).toEqual([1000, 400_000]);
    expect(built.sizeBytes).toBeLessThan(MAX_BYTES);
    expect(peak).toBeLessThan(LIMIT);
  }, 600_000);
});
