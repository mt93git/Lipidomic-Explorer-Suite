// @vitest-environment node
// Risk 35 (2026-12-08): an order's "No results TXT" reminder is done with only when at least one email actually went
// out. With sending off every email is skipped, and the reminder must stay due so it goes out once sending is on.
// Fake transports only; nothing reaches Resend. Synthetic data only.
import { describe, expect, it } from "vitest";
import { OFF_REASON, reminderSent, runNotificationOutcome, type AudiencePerson, type NotificationEvent, type NotifyConfig } from "@/lib/notifications";

const late: NotificationEvent = { kind: "results_missing", orderId: "o-59", code: "ORD059", title: "Plasma lipids", clientId: "c-1", clientName: "Example Cedar",
  requestedBy: null, days: 3, acquiredAt: "2099-01-01T12:00:00Z" };
const person = (userId: string, labRole: string, off: string[] = [], domain = "lab.example.test"): AudiencePerson =>
  ({ userId, email: `${userId}@${domain}`, labRole, clientRole: null, off });
const staff = [person("ana", "operator"), person("ben", "admin")];
const on: NotifyConfig = { send: true, offReason: OFF_REASON, allow: null, apiKey: "re_test", from: "Lab <lab@lab.example.test>", origin: null };
const quiet = { log: async () => undefined, pause: async () => undefined, report: () => undefined };
const ok = async () => undefined;
const refused = async () => { throw new Error("Resend answered 503"); };

describe("reminderSent", () => {
  it("is true only when one entry was sent", () => {
    expect(reminderSent([{ status: "skipped" }, { status: "sent" }])).toBe(true);
    expect(reminderSent([{ status: "sent" }, { status: "failed" }])).toBe(true);
    expect(reminderSent([{ status: "skipped" }, { status: "skipped" }])).toBe(false);
    expect(reminderSent([{ status: "failed" }, { status: "skipped" }])).toBe(false);
    expect(reminderSent([])).toBe(false);
  });
});

describe("runNotificationOutcome: when the results reminder is done with", () => {
  it("sending off: every email skipped, so the reminder stays due", async () => {
    const outcome = await runNotificationOutcome(late, { ...quiet, audience: async () => staff, config: { ...on, send: false }, transport: ok });
    expect(outcome.entries.map(entry => [entry.userId, entry.status, entry.error])).toEqual([["ana", "skipped", OFF_REASON], ["ben", "skipped", OFF_REASON]]);
    expect(outcome.done).toBe(false);
  });

  it("everyone outside the allowlist or turned off: skipped only, still due", async () => {
    const audience = [person("ana", "operator", ["results_missing"]), person("ben", "admin", [], "elsewhere.example.test")];
    const outcome = await runNotificationOutcome(late, { ...quiet, audience: async () => audience, config: { ...on, allow: ["lab.example.test"] }, transport: ok });
    expect(outcome.entries.map(entry => entry.status)).toEqual(["skipped", "skipped"]);
    expect(outcome.done).toBe(false);
  });

  it("nobody to email: still due", async () => {
    expect((await runNotificationOutcome(late, { ...quiet, audience: async () => [], config: on, transport: ok })).done).toBe(false);
  });

  it("one email sent, one skipped: done", async () => {
    const audience = [person("ana", "operator", ["results_missing"]), person("ben", "admin")];
    const outcome = await runNotificationOutcome(late, { ...quiet, audience: async () => audience, config: on, transport: ok });
    expect(outcome.entries.map(entry => entry.status)).toEqual(["skipped", "sent"]);
    expect(outcome.done).toBe(true);
  });

  it("every send failed: still due; some sent and some failed: done, so nobody gets it twice", async () => {
    expect((await runNotificationOutcome(late, { ...quiet, audience: async () => staff, config: on, transport: refused })).done).toBe(false);
    let calls = 0;
    const second = async () => { if (calls++ > 0) throw new Error("Resend answered 503"); };
    const outcome = await runNotificationOutcome(late, { ...quiet, audience: async () => staff, config: on, transport: second });
    expect(outcome.entries.map(entry => entry.status)).toEqual(["sent", "failed"]);
    expect(outcome.done).toBe(true);
  });
});
