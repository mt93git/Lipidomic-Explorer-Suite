// admin.notification_outbox as 0085, 0086 and 0087 write it, in memory, for the seam tests: queue_notification,
// take_notification_outbox_row (one due row at a time, a 15-minute reservation, the recipients already logged sent or
// skipped, the row's logical identity; exhausted rows are never taken), close_notification_outbox (only the holder;
// done, a results reminder that reached nobody postponed, retry with a growing wait and gave_up after the sixth attempt
// except a release or withdrawal email, postpone and release giving the attempt back; lost otherwise),
// expire_notification_outbox (closes exhausted rows, then reports every row given up or expired and not acknowledged,
// and every release or withdrawal email overdue, at most hourly), acknowledge_notification_outbox,
// notification_audience_page and notification_outbox_person (the audience as `audience` holds it now, by user id; the
// matrix row in `rules`; `stale` rows answer fresh false), notification_outbox_requester (`requesters`), and the
// unique sent or skipped log row per outbox row and person (23505). `clock` stands for the database's now().
// Synthetic data only.
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code: string; message?: string } | null };
export type FakeOutboxRow = {
  id: string; kind: string; event: Row | null; attempts: number; token: string | null; reservedUntil: number | null; dueAt: number; createdAt: number;
  firstClaimedAt: number | null; done: boolean; outcome: string | null; key: string | null; alertReportedAt: number | null; alertAck: boolean;
};
export type FakePerson = { user_id: string; email: string | null; lab_role: string | null; client_role: string | null; off: string[]; client_id?: string | null };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function createFakeOutbox(audience: FakePerson[] = []) {
  let seq = 0;
  const rows: FakeOutboxRow[] = [];
  // Every log row written, and the same grouped by outbox row (in the order of each group's first row).
  const log: Row[] = [];
  const logged: Row[][] = [];
  const groups = new Map<unknown, Row[]>();
  const mandatory = (kind: string) => kind === "dataset_released" || kind === "dataset_withdrawn";
  const exhausted = (row: FakeOutboxRow) => !mandatory(row.kind) && !(row.kind === "results_missing" && row.attempts === 0)
    && (row.attempts >= 6 || (row.firstClaimedAt !== null && row.firstClaimedAt <= box.clock - 23 * HOUR) || row.createdAt <= box.clock - 7 * 24 * HOUR);
  const giveBack = (row: FakeOutboxRow) => { row.attempts = Math.max(row.attempts - 1, 0); if (row.attempts === 0) row.firstClaimedAt = null; };
  const free = (row: FakeOutboxRow) => row.reservedUntil === null || row.reservedUntil <= box.clock;
  const members = (clientId: unknown) => box.audience.filter(person => person.email && (person.lab_role || (clientId && person.client_id === clientId)))
    .map(({ client_id: _client, ...person }) => person).sort((a, b) => a.user_id.localeCompare(b.user_id));
  const box = {
    // Starts at the real time: the worker compares the reservation with its own clock (ASTR15).
    clock: Date.now(),
    rows, log, logged, audience,
    // The next n log inserts fail (a provider success whose mark was not written).
    failLogInserts: 0,
    // Called right before the n-th recipient check answers (a test changes the audience or the clock there).
    beforeRecipient: null as null | ((userId: string) => void),
    calls: [] as string[],
    // The matrix row in force per kind, as notification_outbox_person answers it (none: null, the default).
    rules: {} as Record<string, Row>,
    // Rows whose event, built again now, is no longer the one taken (notification_outbox_person answers fresh false).
    stale: new Set<string>(),
    // The declined requester's address per outbox row (notification_outbox_requester; none: erased).
    requesters: {} as Record<string, string | null>,
    add(event: Row, dueInMs = 0, key: string | null = null): string {
      const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
      rows.push({ id, kind: String(event.kind), event, attempts: 0, token: null, reservedUntil: null, dueAt: box.clock + dueInMs, createdAt: box.clock, firstClaimedAt: null, done: false, outcome: null, key, alertReportedAt: null, alertAck: false });
      return id;
    },
    // The holder stopped: its reservation ran out.
    expire(id?: string) { for (const row of rows) if ((!id || row.id === id) && row.reservedUntil !== null) row.reservedUntil = box.clock - 1; },
    pending: () => rows.filter(row => !row.done),
    rpc(fn: string, args: Row = {}): Result | null {
      box.calls.push(fn);
      if (fn === "queue_notification") return { data: box.add(args.p_event as Row), error: null };
      // take_notification_outbox_row (0088): the row with its logical identity. 0086's take_notification_outbox (an
      // older Admin) is not answered here: this Admin never calls it.
      if (fn === "take_notification_outbox_row") {
        const row = rows.filter(item => !item.done && item.dueAt <= box.clock && free(item) && !exhausted(item) && (!args.p_id || item.id === args.p_id))
          .sort((a, b) => a.dueAt - b.dueAt)[0];
        if (!row) return { data: [], error: null };
        row.attempts++;
        row.token = `token-${++seq}`;
        row.reservedUntil = box.clock + 15 * MINUTE;
        row.firstClaimedAt ??= box.clock;
        const doneUsers = log.filter(item => item.outbox_id === row.id && (item.status === "sent" || item.status === "skipped")).map(item => item.user_id);
        const event = box.stale.has(row.id) ? (box.stale.delete(row.id), { ...row.event, rebuilt: true }) : row.event;
        row.event = event;
        return { data: [{ id: row.id, kind: row.kind, event, attempts: row.attempts, claim_token: row.token, claimed_until: new Date(row.reservedUntil).toISOString(), done_users: doneUsers, idem_key: row.key ?? row.id }], error: null };
      }
      if (fn === "close_notification_outbox") {
        const row = rows.find(item => item.id === args.p_id && item.token === args.p_token && !item.done);
        if (!row) return { data: "lost", error: null };
        const finish = (outcome: string) => { row.done = true; row.outcome = outcome; row.event = null; row.reservedUntil = null; return { data: outcome, error: null }; };
        if (args.p_result === "done" && row.kind === "results_missing" && !log.some(item => item.outbox_id === row.id && item.status === "sent")) {
          giveBack(row); row.reservedUntil = null; row.dueAt = box.clock + HOUR;
          return { data: "postponed", error: null };
        }
        if (args.p_result === "done") return finish("done");
        if (args.p_result === "retry") {
          if (row.attempts >= 6 && !mandatory(row.kind)) return finish("gave_up");
          row.reservedUntil = box.clock + Math.min(row.attempts, 4) * 15 * MINUTE;
          return { data: "retry", error: null };
        }
        if (args.p_result === "postpone") {
          giveBack(row);
          row.reservedUntil = null;
          row.dueAt = box.clock + 15 * MINUTE;
          return { data: "postponed", error: null };
        }
        giveBack(row);
        row.reservedUntil = box.clock;
        return { data: "released", error: null };
      }
      if (fn === "expire_notification_outbox") {
        for (const row of rows.filter(item => !item.done && free(item) && exhausted(item)).slice(0, Number(args.p_limit ?? 100))) {
          row.done = true; row.outcome = row.attempts >= 6 ? "gave_up" : "expired"; row.event = null; row.reservedUntil = null;
        }
        const out = rows.filter(row => ((row.outcome === "gave_up" || row.outcome === "expired") && !row.alertAck)
            || (!row.done && mandatory(row.kind) && (row.attempts >= 6 || row.createdAt <= box.clock - 24 * HOUR)))
          .filter(row => row.alertReportedAt === null || row.alertReportedAt <= box.clock - HOUR)
          .slice(0, Number(args.p_limit ?? 100)).map(row => {
            row.alertReportedAt = box.clock;
            return { id: row.id, kind: row.kind, outcome: row.outcome ?? "overdue" };
          });
        return { data: out, error: null };
      }
      if (fn === "acknowledge_notification_outbox") {
        const ids = (args.p_ids ?? []) as string[];
        const acked = rows.filter(row => ids.includes(row.id) && (row.outcome === "gave_up" || row.outcome === "expired") && !row.alertAck);
        for (const row of acked) row.alertAck = true;
        return { data: acked.length, error: null };
      }
      if (fn === "notification_outbox_requester") {
        box.beforeRecipient?.("requester");
        if (!box.holds(args)) return { data: [{ held: false, fresh: null, done: null, email: null }], error: null };
        if (box.stale.has(String(args.p_id))) return { data: [{ held: true, fresh: false, done: null, email: null }], error: null };
        const done = log.some(item => item.outbox_id === args.p_id && (item.status === "sent" || item.status === "skipped"));
        return { data: [{ held: true, fresh: true, done, email: box.requesters[String(args.p_id)] ?? null }], error: null };
      }
      // Without an audience of its own, the test's client answers notification_audience_page (see wrap).
      if ((fn === "notification_audience_page" || fn === "notification_outbox_person") && box.audience.length === 0) return null;
      if (fn === "notification_audience_page") {
        const users = [...new Set(members(args.p_client_id).map(person => person.user_id))].filter(user => !args.p_after || user > String(args.p_after)).slice(0, Number(args.p_limit));
        return { data: members(args.p_client_id).filter(person => users.includes(person.user_id)), error: null };
      }
      if (fn === "notification_outbox_person") {
        box.beforeRecipient?.(String(args.p_user_id));
        return box.person(args, members(args.p_client_id));
      }
      return null;
    },
    // admin.notification_outbox_person's first check: p_token holds the row for at least one more minute.
    holds(args: Row): boolean {
      const row = rows.find(item => item.id === args.p_id);
      return !!row && row.token === args.p_token && !row.done && row.reservedUntil !== null && row.reservedUntil > box.clock + MINUTE;
    },
    // admin.notification_outbox_person's answer from the audience `people` (FakePerson rows without client_id).
    person(args: Row, people: Row[], ruleNow?: Row | null): Result {
      const blank = { user_id: null, email: null, lab_role: null, client_role: null, off: null };
      if (!box.holds(args)) return { data: [{ held: false, fresh: null, rule: null, ...blank }], error: null };
      const row = rows.find(item => item.id === args.p_id)!;
      if (box.stale.has(row.id)) return { data: [{ held: true, fresh: false, rule: null, ...blank }], error: null };
      const rule = box.rules[row.kind] ?? ruleNow ?? null;
      const mine = people.filter(person => person.user_id === args.p_user_id);
      return { data: mine.length ? mine.map(person => ({ held: true, fresh: true, rule, ...person })) : [{ held: true, fresh: true, rule, ...blank }], error: null };
    },
    insertLog(row: Row): { error: { code: string } | null } {
      if (box.failLogInserts > 0) { box.failLogInserts--; return { error: { code: "57014" } }; }
      if (row.outbox_id && (row.status === "sent" || row.status === "skipped")
          && log.some(item => item.outbox_id === row.outbox_id && item.user_id === row.user_id && (item.status === "sent" || item.status === "skipped"))) {
        return { error: { code: "23505" } };
      }
      log.push(row);
      let group = groups.get(row.outbox_id);
      if (!group) { group = []; groups.set(row.outbox_id, group); logged.push(group); }
      group.push(row);
      return { error: null };
    },
    // The service client with the outbox's functions and the email log answered here; anything else goes to `client`.
    wrap<T extends { rpc: (...args: never[]) => unknown; from?: (table: string) => unknown }>(client: T): T {
      return {
        ...client,
        rpc: async (fn: string, args?: Row) => {
          const own = box.rpc(fn, args);
          if (own) return own;
          const ask = client.rpc as unknown as (fn: string, args?: Row) => Promise<Result>;
          // The test's client holds the audience (notification_audience_page): one person is read again from it.
          if (fn === "notification_outbox_person") {
            box.beforeRecipient?.(String(args?.p_user_id));
            if (!box.holds(args ?? {})) return box.person(args ?? {}, []);
            const page = await ask("notification_audience_page", { p_client_id: args?.p_client_id ?? null, p_after: null, p_limit: 1000 });
            if (page.error) return page;
            // The matrix row in force, as the test's client holds it (admin.notification_rule).
            const kind = rows.find(item => item.id === args?.p_id)?.kind;
            type RuleQuery = { select: (columns: string) => { eq: (column: string, value: unknown) => { maybeSingle: () => Promise<{ data: Row | null }> } } };
            const table = client.from?.("notification_rule") as RuleQuery | undefined;
            const ruleNow = kind && table ? (await table.select("kind, lab_roles, step_owner, client_admin, requester, client_members, days").eq("kind", kind).maybeSingle()).data : null;
            return box.person(args ?? {}, (page.data ?? []) as Row[], ruleNow);
          }
          return ask(fn, args);
        },
        from: (table: string) => table === "notification_log"
          ? { insert: async (row: Row | Row[]) => { for (const item of Array.isArray(row) ? row : [row]) { const result = box.insertLog(item); if (result.error) return result; } return { error: null }; } }
          : client.from?.(table),
      } as T;
    },
  };
  return box;
}
export type FakeOutbox = ReturnType<typeof createFakeOutbox>;
