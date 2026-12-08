// @vitest-environment node
// 0066, review of 2026-12-08 (Codex astra, round 1): the order page's unlinked samples (ASTR7 masking, ASTR9 refusals kept
// with their reason even when the sample keeps a previous link) and the demo's link and merge, which follow the
// database's rules (ASTR15; ASTR6/8/11/12 for the merge). Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderStudy } from "@/lib/data/studies";
import { getEnvironment } from "@/lib/environment";
import { assignVisits, emptyStudyState, type DemoStudyState, type Visit } from "@/lib/study";
import { createAdminClient } from "@/lib/supabase/server";
import { COMMENTS_TWO, EXCLUDED_DROP, mergeDemoVisits, PARTNERS_DIFFER } from "@/lib/visit-fix";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));

beforeEach(() => { vi.clearAllMocks(); });

describe("the order page's unlinked samples (live)", () => {
  const live = (tables: Parameters<typeof fakePostgrest>[0]) => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    const db = fakePostgrest(tables);
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc: vi.fn(), from: db.from }) } as never);
  };
  const base = {
    order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-1", archived_at: null }],
    study: [{ id: "s-1", client_id: "c-1", code: "STD004", title: "Synthetic follow-up", study_number: 4, archived_at: null }],
  };

  it("ASTR9: a refused sample that keeps its previous link is listed with why, and a cleared refusal is not", async () => {
    live({ ...base,
      sample: [
        { id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", visit_id: "v-1", archived_at: null, sample_number: 1, patient_term: "SYN-001", time_point_term: "D1500" },
        { id: "x-2", sample_code: "ORD061-S002", order_id: "o-1", visit_id: "v-2", archived_at: null, sample_number: 2, patient_term: "SYN-001", time_point_term: "D3" },
      ],
      sample_link_refusal: [
        { sample_id: "x-1", order_id: "o-1", reason: "The Atlas visit day must be between 0 and 999", cleared_at: null },
        { sample_id: "x-2", order_id: "o-1", reason: "Synthetic old refusal", cleared_at: "2099-03-01T10:00:00Z" },
      ],
    });
    expect((await getOrderStudy("ORD061")).unlinked).toEqual([
      { code: "ORD061-S001", patientTerm: "SYN-001", timePointTerm: "D1500", reason: "The Atlas visit day must be between 0 and 999", keepsLink: true },
    ]);
  });

  it("ASTR7: a patient term that looks like a record number never reaches the page", async () => {
    live({ ...base,
      sample: [{ id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", visit_id: null, archived_at: null, sample_number: 1, patient_term: "MRN 123-4567", time_point_term: "D1" }],
    });
    const study = await getOrderStudy("ORD061");
    expect(study.unlinked).toEqual([{ code: "ORD061-S001", patientTerm: "hidden: it looks like a record number", timePointTerm: "D1" }]);
    expect(JSON.stringify(study)).not.toMatch(/4567/);
  });
});

describe("the demo's link (ASTR15) and merge, as the database's", () => {
  const ids = () => { let n = 0; return () => `id-${++n}`; };
  const withTubes = (visits: Visit[], codes: Record<string, string>): DemoStudyState => ({
    ...emptyStudyState(), visits,
    patients: Object.entries(codes).map(([id, code]) => ({ id, clientId: "c-1", code, status: "pending_clinical" as const, diseaseCategory: null })),
  });

  it("ASTR15: Link again dates the patient's only pending tube instead of creating another visit; never a donor's, never two days", () => {
    const state = withTubes([
      { id: "pending", patientId: "p-1", day: null, label: null, receivedOn: "2099-03-01" },
      { id: "two", patientId: "p-2", day: null, label: null },
      { id: "donor", patientId: "p-3", day: null, label: null },
    ], { "p-1": "P-1", "p-2": "P-2", "p-3": "Donor-3" });
    const samples = [
      { code: "S1", sampleNumber: 1, patient_term: "P-1", time_point_term: "D4" },
      { code: "S2", sampleNumber: 2, patient_term: "P-2", time_point_term: "D1" },
      { code: "S3", sampleNumber: 3, patient_term: "P-2", time_point_term: "D2" },
      { code: "S4", sampleNumber: 4, patient_term: "Donor-3", time_point_term: "D7" },
    ];
    const { state: next, report } = assignVisits(state, "c-1", samples, ids());
    expect(next.sampleVisit.S1).toBe("pending");
    expect(next.visits.find(visit => visit.id === "pending")?.day).toBe(4);
    expect(report).toMatchObject({ visitsDated: 1, visitsCreated: 2 });
    // P-2 names two new days: its pending tube stays pending. The donor's sample goes to its tube without a day.
    expect(next.visits.find(visit => visit.id === "two")?.day).toBeNull();
    expect(next.sampleVisit.S4).toBe("donor");
    expect(next.visits.filter(visit => visit.patientId === "p-3").map(visit => visit.day)).toEqual([null]);
  });

  it("the merge refuses two comments, two partner centres and an excluded tube merged away, and gives a donor no day", () => {
    const tube = (id: string, day: number | null, extra: Partial<Visit> = {}): Visit => ({ id, patientId: "p-1", day, label: null, ...extra });
    expect(() => mergeDemoVisits([tube("k", 1, { comment: "Ref 123" }), tube("d", null, { comment: "4567 ok" })], "k", "d")).toThrow(COMMENTS_TWO);
    expect(() => mergeDemoVisits([tube("k", 1, { partnerRecipient: "Synthetic North" }), tube("d", null, { partnerRecipient: "Synthetic South" })], "k", "d")).toThrow(PARTNERS_DIFFER);
    const excluded = [{ seq: 1, excluded: true, reason: "other" as const, note: "Synthetic exclusion", by: null, at: "2099-03-01T10:00:00Z" }];
    expect(() => mergeDemoVisits([tube("k", 1), tube("d", null, { atlasExclusions: excluded })], "k", "d")).toThrow(EXCLUDED_DROP);
    expect(mergeDemoVisits([tube("k", null, { tubeToken: "T-BBBBB" }), tube("d", 7)], "k", "d", "Donor-8")[0].day).toBeNull();
  });
});
