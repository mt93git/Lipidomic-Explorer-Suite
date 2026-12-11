// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  auditActor, auditChanges, auditEntities, auditHref, auditSummary, parseAuditFilters, type AuditContext, type AuditEvent,
} from "@/lib/audit";

// Synthetic ids and people only.
const STEPH = "5e5e5e5e-0000-4000-8000-000000000001";
const PAULA = "5e5e5e5e-0000-4000-8000-000000000002";
const ORDER = "0d0d0d0d-0000-4000-8000-000000000080";
const DATASET = "da7a0000-0000-4000-8000-000000000001";
const ctx: AuditContext = {
  people: { [STEPH]: "Stephania (simulated)", [PAULA]: "Paula (simulated)" },
  orders: { [ORDER]: "ORD080" },
  datasets: { [DATASET]: { orderId: ORDER, version: 1 } },
};
const event = (patch: Partial<AuditEvent>): AuditEvent => ({
  id: 1, createdAt: "2026-11-08T15:00:00Z", actor: STEPH, entity: "dataset", entityId: DATASET, action: "INSERT", before: null, after: null, ...patch,
});
const builtRow = { id: DATASET, order_id: ORDER, client_id: "c1", version: 1, status: "built", project_id: null, companion_path: null, released_at: null, created_at: "2026-11-08T14:00:00Z" };
const release = event({
  action: "UPDATE",
  before: builtRow,
  after: { ...builtRow, status: "released", project_id: "7e470000-0000-4000-8000-000000000001", companion_path: "c1/ORD080/companion.xlsx", released_at: "2026-11-08T15:00:00Z" },
});

describe("auditSummary: one human line per event", () => {
  it("names a dataset release, a build and a withdrawal by order code and version", () => {
    expect(auditSummary(release, ctx)).toBe("Dataset ORD080 v1 released");
    expect(auditSummary(event({ after: builtRow }), ctx)).toBe("Dataset ORD080 v1 built");
    const withdrawn = event({ action: "UPDATE", before: { ...builtRow, status: "released" }, after: { ...builtRow, status: "withdrawn", archived_at: "2026-11-09T10:00:00Z", archived_reason: "wrong metadata" } });
    expect(auditSummary(withdrawn, ctx)).toBe("Dataset ORD080 v1 withdrawn");
  });

  it("names a signature by its dataset and role", () => {
    const signed = event({ entity: "signature", entityId: "51900000-0000-4000-8000-000000000001", after: { dataset_id: DATASET, user_id: STEPH, role: "approved", note: null } });
    expect(auditSummary(signed, ctx)).toBe("Signature added to ORD080 v1 (Approved)");
  });

  it("names an order's stage change and its creation", () => {
    const moved = event({ entity: "order", entityId: ORDER, action: "UPDATE", before: { id: ORDER, code: "ORD080", stage: "received" }, after: { id: ORDER, code: "ORD080", stage: "registered" } });
    expect(auditSummary(moved, ctx)).toBe("Order ORD080 moved to Registered");
    expect(auditSummary({ ...moved, before: { ...moved.before, stage: "excel_built" }, after: { ...moved.after, stage: "released" } }, ctx)).toBe("Order ORD080 moved to Released");
    expect(auditSummary(event({ entity: "order", entityId: ORDER, after: { id: ORDER, code: "ORD080", stage: "request" } }), ctx)).toBe("Order ORD080 created");
  });

  it("names a release policy by its count and signers, or any lab owner or admin when nobody is listed", () => {
    const policy = event({ entity: "release_policy", after: { eligible_signers: [PAULA, STEPH], required_signatures: 2, set_by: STEPH } });
    expect(auditSummary(policy, ctx)).toBe("Release policy changed: 2 of Paula (simulated), Stephania (simulated)");
    expect(auditSummary(event({ entity: "release_policy", after: { eligible_signers: [], required_signatures: 3 } }), ctx)).toBe("Release policy changed: 3 of any lab owner or admin");
  });

  it("names the pilot's earlier steps: shipment, samples and the results file", () => {
    expect(auditSummary(event({ entity: "shipment", after: { order_id: ORDER, carrier: "FedEx" } }), ctx)).toBe("Shipment received for ORD080");
    expect(auditSummary(event({ entity: "sample", after: { order_id: ORDER, sample_code: "ORD080-S001", full_name: "S1" } }), ctx)).toBe("Sample ORD080-S001 registered");
    expect(auditSummary(event({ entity: "result_file", after: { order_id: ORDER, status: "accepted" } }), ctx)).toBe("Results file accepted for ORD080");
  });

  it("falls back to <Entity> <inserted|updated> for every other shape", () => {
    expect(auditSummary(event({ entity: "batch_version", after: { version: 1 } }), ctx)).toBe("Batch version inserted");
    expect(auditSummary(event({ entity: "instrument", action: "UPDATE", before: { name: "A" }, after: { name: "B" } }), ctx)).toBe("Instrument updated");
    expect(auditSummary(event({ entity: "widget_part", action: "UPDATE", before: {}, after: {} }), ctx)).toBe("Widget part updated");
    // A dataset update that is not a status change, or an event whose row is missing.
    expect(auditSummary(event({ action: "UPDATE", before: builtRow, after: { ...builtRow, companion_path: "x" } }), ctx)).toBe("Dataset updated");
    expect(auditSummary(event({ entity: "signature", after: null }), ctx)).toBe("Signature inserted");
    expect(auditSummary(event({ entity: "client", action: "UPDATE", before: { name: "A", nexo_access: false }, after: { name: "B", nexo_access: false } }), ctx)).toBe("Client updated");
  });

  it("names deliverables (F4) by title and order, and the per-client Nexo switch", () => {
    const file = { title: "Study report", order_id: "o-1", visible_to_client: false, archived_at: null };
    const fctx = { ...ctx, orders: { ...ctx.orders, "o-1": "ORD040" } };
    expect(auditSummary(event({ entity: "deliverable", after: file }), fctx)).toBe('File "Study report" for ORD040 added');
    expect(auditSummary(event({ entity: "deliverable", after: { ...file, visible_to_client: true } }), fctx)).toBe('File "Study report" for ORD040 added and shown to the client');
    expect(auditSummary(event({ entity: "deliverable", action: "UPDATE", before: file, after: { ...file, visible_to_client: true } }), fctx)).toBe('File "Study report" for ORD040 shown to the client');
    expect(auditSummary(event({ entity: "deliverable", action: "UPDATE", before: { ...file, visible_to_client: true }, after: file }), fctx)).toBe('File "Study report" for ORD040 hidden from the client');
    expect(auditSummary(event({ entity: "deliverable", action: "UPDATE", before: file, after: { ...file, archived_at: "2026-11-10T10:00:00Z" } }), fctx)).toBe('File "Study report" for ORD040 retired');
    expect(auditSummary(event({ entity: "client", action: "UPDATE", before: { name: "Example Cedar", nexo_access: false }, after: { name: "Example Cedar", nexo_access: true } }), ctx)).toBe("Nexo access turned on for Example Cedar");
    const cedar = { name: "Example Cedar", nexo_access: true, members_prepare: false };
    expect(auditSummary(event({ entity: "client", action: "UPDATE", before: cedar, after: { ...cedar, members_prepare: true } }), ctx)).toBe("Members may prepare in Nexo turned on for Example Cedar");
    expect(auditSummary(event({ entity: "client", action: "UPDATE", before: { ...cedar, members_prepare: true }, after: cedar }), ctx)).toBe("Members may prepare in Nexo turned off for Example Cedar");
  });

  it("names box placements (0025): placed, moved out, removed", () => {
    const slot = { box: "F1-R1-B02", position: "A1", archived_at: null, archived_reason: null };
    const gone = (reason: string) => ({ ...slot, archived_at: "2026-11-10T10:00:00Z", archived_reason: reason });
    expect(auditSummary(event({ entity: "box_position", after: slot }), ctx)).toBe("Aliquot placed in box F1-R1-B02 position A1");
    expect(auditSummary(event({ entity: "box_position", action: "UPDATE", before: slot, after: gone("moved") }), ctx)).toBe("Aliquot moved out of box F1-R1-B02 position A1");
    expect(auditSummary(event({ entity: "box_position", action: "UPDATE", before: slot, after: gone("used up") }), ctx)).toBe("Aliquot removed from box F1-R1-B02 position A1");
  });

  it("names an activation email (0029) by the person it went to; listed in the entity menu", () => {
    expect(auditSummary(event({ entity: "activation_email", entityId: PAULA, after: { user_id: PAULA, name: "Kai Sample" } }), ctx)).toBe("Activation email sent to Kai Sample");
    expect(auditSummary(event({ entity: "activation_email", entityId: PAULA, after: { user_id: PAULA } }), ctx)).toBe("Activation email sent to Paula (simulated)");
    expect(auditEntities).toContainEqual({ value: "activation_email", label: "Activation email" });
  });

  it("shows no address of a row written before 0089: an invitation's email, an activation email's name that is an address", () => {
    const invited = { id: "i1", email: "someone@example.test", lab_role: "operator", client_id: null, client_role: null, revoked_at: null };
    const insert = auditChanges(event({ entity: "invitation", entityId: "i1", after: invited }), ctx);
    expect(insert.map(change => change.field)).toContain("Lab role");
    expect(JSON.stringify(insert)).not.toContain("example.test");
    const revoke = auditChanges(event({ entity: "invitation", entityId: "i1", action: "UPDATE", before: invited, after: { ...invited, revoked_at: "2026-11-08T15:00:00Z" } }), ctx);
    expect(revoke).toHaveLength(1);
    expect(JSON.stringify(revoke)).not.toContain("example.test");
    const sent = event({ entity: "activation_email", entityId: PAULA, after: { user_id: PAULA, name: "paula@example.test" } });
    expect(auditSummary(sent, ctx)).toBe("Activation email sent to Paula (simulated)");
    expect(JSON.stringify(auditChanges(sent, ctx))).not.toContain("example.test");
    // A name that is not an address is shown as before (0089 writes no address; a member may be named otherwise).
    expect(auditChanges(event({ entity: "activation_email", entityId: PAULA, after: { user_id: PAULA, name: "Kai Sample" } }), ctx).map(change => change.after)).toContain("Kai Sample");
    // 0094: a client member's name that was their email (0023), on either side of a change, in the log and the CSV.
    const member = { user_id: PAULA, client_id: "c1", role: "viewer" };
    const renamed = auditChanges(event({ entity: "client_member", entityId: "m1", action: "UPDATE", before: { ...member, display_name: "paula＠localhost" }, after: { ...member, display_name: "Member Azure Heron" } }), ctx);
    expect(JSON.stringify(renamed)).not.toContain("localhost");
    const named = auditChanges(event({ entity: "client_member", entityId: "m1", action: "UPDATE", before: { ...member, display_name: null }, after: { ...member, display_name: "paula@example.test" } }), ctx);
    expect(JSON.stringify(named)).not.toContain("example.test");
    expect(auditChanges(event({ entity: "client_member", entityId: "m1", action: "UPDATE", before: { ...member, display_name: "Member Azure Heron" }, after: { ...member, display_name: "Paula Example" } }), ctx).map(change => change.after)).toContain("Paula Example");
  });

  it("names an audit log export (0042) by its row count and filter; listed in the entity menu", () => {
    expect(auditSummary(event({ entity: "audit_export", entityId: null, after: { entity: "order", order: "ORD080", rows: 12, truncated: false } }), ctx)).toBe("Audit log exported: 12 rows, entity order, ORD080");
    expect(auditSummary(event({ entity: "audit_export", entityId: null, after: { entity: "box_position", order: null, rows: 1, truncated: false } }), ctx)).toBe("Audit log exported: 1 row, entity box position");
    expect(auditSummary(event({ entity: "audit_export", entityId: null, after: { entity: null, order: null, rows: 10000, truncated: true } }), ctx)).toBe("Audit log exported: 10000 rows (more existed), all events");
    expect(auditEntities).toContainEqual({ value: "audit_export", label: "Audit log export" });
  });

  it("names a tube dated by hand and two tubes merged (0066); listed in the entity menu", () => {
    expect(auditSummary(event({ entity: "visit_day", entityId: null, after: { day: 5, reason: "Synthetic reason text" } }), ctx)).toBe("Tube dated by hand: day 5");
    expect(auditSummary(event({ entity: "visit_merge", entityId: null, after: { day: 7, samples_moved: 2, reason: "Synthetic reason text" } }), ctx)).toBe("Two tubes merged (2 samples moved), day 7");
    expect(auditSummary(event({ entity: "visit_merge", entityId: null, after: { day: null, samples_moved: 1 } }), ctx)).toBe("Two tubes merged (1 sample moved)");
    expect(auditEntities).toContainEqual({ value: "visit_day", label: "Tube day set by hand" });
    expect(auditEntities).toContainEqual({ value: "visit_merge", label: "Tubes merged" });
  });

  it("reads the client's Nexo switches as on/off in the changed fields", () => {
    const cedar = { name: "Example Cedar", nexo_access: false, members_prepare: false };
    expect(auditChanges(event({ entity: "client", action: "UPDATE", before: cedar, after: { ...cedar, nexo_access: true } }), ctx)).toEqual([{ field: "Nexo access", before: "off", after: "on" }]);
    expect(auditChanges(event({ entity: "client", action: "UPDATE", before: { ...cedar, nexo_access: true }, after: { ...cedar, nexo_access: true, members_prepare: true } }), ctx))
      .toEqual([{ field: "Members may prepare in Nexo", before: "off", after: "on" }]);
    expect(auditChanges(event({ entity: "client", action: "UPDATE", before: { ...cedar, nexo_access: true, members_prepare: true }, after: cedar }), ctx)).toEqual([
      { field: "Nexo access", before: "on", after: "off" }, { field: "Members may prepare in Nexo", before: "on", after: "off" },
    ]);
  });

  it("still reads when the order or dataset is not in the context", () => {
    expect(auditSummary(event({ after: { ...builtRow, order_id: "unknown" } }), ctx)).toBe("Dataset v1 built");
    expect(auditSummary(event({ entity: "shipment", after: { order_id: "unknown" } }), ctx)).toBe("Shipment received");
  });
});

describe("auditChanges: the changed fields only, never whole JSON", () => {
  // 0075 (risk 31): a patient's clinical values are not in the audit; the after row names the private fields that changed.
  it("names the private fields that changed, without values, and says nothing when none did", () => {
    const patient = { id: "p1", client_id: "c1", code: "SYN-001", status: "pending_clinical", archived_at: null };
    const filled = event({ entity: "patient", action: "UPDATE", before: patient, after: { ...patient, status: "complete", redacted_fields_changed: ["age", "diagnosis"] } });
    expect(auditChanges(filled, ctx)).toEqual([
      { field: "Status", before: "pending_clinical", after: "complete" },
      { field: "Private fields changed (values not kept)", before: null, after: "age, diagnosis" },
    ]);
    const renamed = event({ entity: "patient", action: "UPDATE", before: patient, after: { ...patient, code: "SYN-002", redacted_fields_changed: [] } });
    expect(auditChanges(renamed, ctx)).toEqual([{ field: "Code", before: "SYN-001", after: "SYN-002" }]);
    const created = event({ entity: "patient", action: "INSERT", after: { ...patient, redacted_fields_changed: [] } });
    expect(auditChanges(created, ctx).map(change => change.field)).not.toContain("Private fields changed (values not kept)");
    const createdWithValues = event({ entity: "patient", action: "INSERT", after: { ...patient, redacted_fields_changed: ["sex"] } });
    expect(auditChanges(createdWithValues, ctx)).toContainEqual({ field: "Private fields changed (values not kept)", before: null, after: "sex" });
  });

  it("lists an update's changed fields before → after, people and orders by name, instants in lab time", () => {
    expect(auditChanges(release, ctx)).toEqual([
      { field: "Status", before: "built", after: "released" },
      { field: "Project id", before: "—", after: "7e470000-0000-4000-8000-000000000001" },
      { field: "Companion path", before: "—", after: "c1/ORD080/companion.xlsx" },
      { field: "Released at", before: "—", after: "Nov 8, 2026, 10:00 EST" },
    ]);
  });

  it("lists an insert's set fields without a before, skipping the row's id and creation time", () => {
    const signed = event({ entity: "signature", after: { id: "s1", created_at: "2026-11-08T15:00:00Z", archived_at: null, dataset_id: DATASET, user_id: STEPH, role: "approved", note: null } });
    expect(auditChanges(signed, ctx)).toEqual([
      { field: "Dataset", before: null, after: "ORD080 v1" },
      { field: "User", before: null, after: "Stephania (simulated)" },
      { field: "Role", before: null, after: "approved" },
    ]);
    const policy = event({ entity: "release_policy", after: { eligible_signers: [PAULA, STEPH], required_signatures: 2 } });
    expect(auditChanges(policy, ctx)).toEqual([
      { field: "Eligible signers", before: null, after: "Paula (simulated), Stephania (simulated)" },
      { field: "Required signatures", before: null, after: "2" },
    ]);
  });

  it("shows nested objects and long text as a short placeholder", () => {
    const file = event({ entity: "result_file", after: { order_id: ORDER, summary: { checks: [1, 2], analytes: ["a"] }, rows: [{ a: 1 }, { b: 2 }], notes: "x".repeat(300) } });
    const changes = auditChanges(file, ctx);
    expect(changes).toContainEqual({ field: "Order", before: null, after: "ORD080" });
    expect(changes).toContainEqual({ field: "Summary", before: null, after: "{2 fields}" });
    expect(changes).toContainEqual({ field: "Rows", before: null, after: "[2 items]" });
    const notes = changes.find(change => change.field === "Notes")!;
    expect(notes.after.length).toBeLessThanOrEqual(121);
    expect(notes.after.endsWith("…")).toBe(true);
    expect(JSON.stringify(changes)).not.toContain("analytes");
  });
});

describe("auditActor", () => {
  it("is the lab staff name, else a short user id, else System", () => {
    expect(auditActor(STEPH, ctx)).toBe("Stephania (simulated)");
    expect(auditActor("abcdef12-0000-4000-8000-000000000009", ctx)).toBe("User abcdef12…");
    expect(auditActor(null, ctx)).toBe("System");
  });
});

describe("filters in the URL", () => {
  it("reads entity, order code and the keyset cursor, dropping what is not valid", () => {
    expect(parseAuditFilters({ entity: "dataset", order: " ord080 ", before: "120" })).toEqual({ entity: "dataset", order: "ORD080", before: 120 });
    expect(parseAuditFilters({ entity: "drop table", order: "", before: "abc" })).toEqual({ entity: null, order: null, before: null });
    expect(parseAuditFilters({ entity: "toString" }).entity).toBeNull();
    expect(parseAuditFilters({ before: "-1" }).before).toBeNull();
    expect(parseAuditFilters({ before: "1.5" }).before).toBeNull();
    expect(parseAuditFilters({ entity: ["dataset", "order"] }).entity).toBe("dataset");
  });

  it("writes them back, omitting what is empty", () => {
    expect(auditHref({ entity: "dataset", order: "ORD080", before: null })).toBe("/audit-log?entity=dataset&order=ORD080");
    expect(auditHref({ entity: null, order: null, before: 51 })).toBe("/audit-log?before=51");
    expect(auditHref({ entity: null, order: null, before: null })).toBe("/audit-log");
  });

  it("offers every audited table as an entity", () => {
    expect(auditEntities.map(item => item.value)).toEqual(expect.arrayContaining(["order", "shipment", "sample", "result_file", "dataset", "signature", "release_policy", "lab_staff"]));
    expect(auditEntities.find(item => item.value === "result_file")?.label).toBe("Results file");
  });
});
