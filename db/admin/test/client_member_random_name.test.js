// 0094_client_member_random_name.sql: a client member without a name gets a random "Member <word> <word>" name, never
// their email address (lab decision, 2026-12-10). Synthetic data only.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { as, C, U, freshDb, id } from './helpers.js';

let db;
afterEach(async () => { await db?.close(); db = undefined; });

const root = fileURLToPath(new URL('..', import.meta.url));
const MIGRATION = readFileSync(root + 'migrations/0094_client_member_random_name.sql', 'utf8');
const RANDOM = /^Member [A-Z][a-z]+ [A-Z][a-z]+$/;
const SEEDED_REQUEST = id(700); // pending: Robin Example, robin@larch.example.test

async function newUser(n, email) {
  await as(db, null);
  await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [id(n), email]);
  return id(n);
}
const invite = (email, clientId, role = 'requester') =>
  db.query('SELECT admin.create_invitation($1, NULL, $2, $3) AS token', [email, clientId, role]).then((r) => r.rows[0].token);
const approve = (requestId, clientId) =>
  db.query("SELECT admin.approve_access_request($1, $2, NULL, NULL, 'requester') AS token", [requestId, clientId]).then((r) => r.rows[0].token);
async function acceptAsServer(token, user) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
  await db.query('SELECT admin.accept_invitation($1, $2)', [token, user]);
}
const nameOf = async (client, user) => {
  await as(db, null);
  return (await db.query('SELECT display_name FROM admin.client_member WHERE client_id = $1 AND user_id = $2', [client, user])).rows[0]?.display_name;
};
const names = async (client) => {
  await as(db, null);
  return (await db.query('SELECT user_id, display_name FROM admin.client_member WHERE client_id = $1 ORDER BY user_id', [client])).rows;
};

describe('0094: accepting an invitation never names a client member by their email', () => {
  test('a plain invitation gives a random name; the audit of the membership holds no address', async () => {
    db = await freshDb();
    const kai = await newUser(811, 'kai@cedar.example.test');
    await as(db, U.admin);
    const token = await invite('kai@cedar.example.test', C.B, 'viewer');
    await as(db, kai);
    await db.query('SELECT admin.accept_my_invitation($1)', [token]);
    const name = await nameOf(C.B, kai);
    expect(name).toMatch(RANDOM);
    const audit = (await db.query("SELECT before, after FROM admin.audit_event WHERE entity = 'client_member' AND (after->>'user_id' = $1 OR before->>'user_id' = $1)", [kai])).rows;
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toMatch(/@/);
  });

  test('the name the person writes when accepting replaces the random one', async () => {
    db = await freshDb();
    const kai = await newUser(812, 'kai@cedar.example.test');
    await as(db, U.admin);
    const token = await invite('kai@cedar.example.test', C.B, 'viewer');
    await as(db, kai);
    await db.query('SELECT admin.accept_my_invitation($1, $2)', [token, 'Kai Cedar']);
    expect(await nameOf(C.B, kai)).toBe('Kai Cedar');
  });

  test('an access request names the member by its full name; a full name that is an address counts as none', async () => {
    db = await freshDb();
    await as(db, U.admin);
    const robin = await newUser(813, 'robin@larch.example.test');
    await as(db, U.admin);
    await acceptAsServer(await approve(SEEDED_REQUEST, C.B), robin);
    expect(await nameOf(C.B, robin)).toBe('Robin Example');

    await db.close(); db = await freshDb();
    await as(db, null);
    await db.query("UPDATE admin.access_request SET full_name = 'robin＠localhost' WHERE id = $1", [SEEDED_REQUEST]);
    const other = await newUser(814, 'robin@larch.example.test');
    await as(db, U.admin);
    await acceptAsServer(await approve(SEEDED_REQUEST, C.B), other);
    expect(await nameOf(C.B, other)).toMatch(RANDOM);
  });

  test('a name that is an address is refused on acceptance by either RPC, and nothing is accepted', async () => {
    db = await freshDb();
    const kai = await newUser(818, 'kai@cedar.example.test');
    await as(db, U.admin);
    const token = await invite('kai@cedar.example.test', C.B, 'viewer');
    for (const name of ['kai@cedar.example.test', ' kai＠localhost ']) {
      await as(db, kai);
      await expect(db.query('SELECT admin.accept_my_invitation($1, $2)', [token, name]), name).rejects.toThrow(/not an email address/);
      await db.exec('RESET ROLE');
      await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
      await db.exec('SET ROLE service_role');
      await expect(db.query('SELECT admin.accept_invitation($1, $2, $3)', [token, kai, name]), name).rejects.toThrow(/not an email address/);
    }
    await as(db, null);
    expect((await db.query("SELECT accepted_at FROM admin.invitation WHERE email = 'kai@cedar.example.test'")).rows[0].accepted_at).toBeNull();
    expect(await nameOf(C.B, kai)).toBeUndefined();
  });

  test('a member who comes back keeps a real name; a name that is an address is replaced', async () => {
    db = await freshDb();
    const ana = await newUser(815, 'ana@alpha.example.test');
    const lee = await newUser(816, 'lee@alpha.example.test');
    await db.query(`INSERT INTO admin.client_member(client_id, user_id, role, display_name, archived_at, archived_reason)
      VALUES ($1, $2, 'viewer', 'Ana Alpha', now(), 'Synthetic: left'), ($1, $3, 'viewer', 'lee＠localhost', now(), 'Synthetic: left')`, [C.B, ana, lee]);
    for (const [user, email] of [[ana, 'ana@alpha.example.test'], [lee, 'lee@alpha.example.test']]) {
      await as(db, U.admin);
      await acceptAsServer(await invite(email, C.B), user);
    }
    expect(await nameOf(C.B, ana)).toBe('Ana Alpha');
    expect(await nameOf(C.B, lee)).toMatch(RANDOM);
  });
});

describe('0094: admin.random_member_name', () => {
  test('two members of one client never share a name while one is free; with all 384 taken the next has a number', async () => {
    db = await freshDb();
    await as(db, null);
    await db.query(`DO $$ BEGIN
      FOR i IN 1..384 LOOP
        INSERT INTO auth.users(id, email) VALUES (('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, 'm' || i || '@example.test');
        INSERT INTO admin.client_member(client_id, user_id, role, display_name)
        VALUES ('${C.B}', ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, 'viewer', admin.random_member_name('${C.B}'));
      END LOOP; END $$`);
    const given = (await db.query("SELECT display_name FROM admin.client_member WHERE client_id = $1 AND display_name LIKE 'Member %'", [C.B])).rows.map((r) => r.display_name);
    expect(given).toHaveLength(384);
    expect(new Set(given).size).toBe(384);
    for (const name of given) expect(name).toMatch(RANDOM);
    expect((await db.query('SELECT admin.random_member_name($1) AS name', [C.B])).rows[0].name).toMatch(/^Member [A-Z][a-z]+ [A-Z][a-z]+ [0-9]+$/);
    // Another client still draws from all of them.
    expect((await db.query('SELECT admin.random_member_name($1) AS name', [C.A])).rows[0].name).toMatch(RANDOM);
  });

  test('neither function is callable by the app roles; the trigger function stays SECURITY DEFINER; pg_temp is searched last', async () => {
    db = await freshDb();
    await as(db, null);
    const rows = (await db.query(`SELECT proname, prosecdef, proconfig, has_function_privilege('authenticated', oid, 'EXECUTE') AS app,
      has_function_privilege('anon', oid, 'EXECUTE') AS anon, has_function_privilege('service_role', oid, 'EXECUTE') AS service
      FROM pg_proc WHERE oid IN ('admin.name_client_member()'::regprocedure, 'admin.random_member_name(uuid)'::regprocedure) ORDER BY proname`)).rows;
    expect(rows.map(({ proname, prosecdef, app, anon, service }) => ({ proname, prosecdef, app, anon, service }))).toEqual([
      { proname: 'name_client_member', prosecdef: true, app: false, anon: false, service: false },
      { proname: 'random_member_name', prosecdef: false, app: false, anon: false, service: false },
    ]);
    for (const r of rows) expect(r.proconfig.join(','), r.proname).toMatch(/^search_path=pg_catalog, ?admin, pg_temp$/);
  });
});

describe('0094: backfill', () => {
  test('every member named by an address gets a random name, archived ones too; real names and empty ones stay; twice is harmless', async () => {
    db = await freshDb();
    const gone = await newUser(817, 'gone@example.test');
    await db.query("INSERT INTO admin.client_member(client_id, user_id, role, display_name, archived_at, archived_reason) VALUES ($1, $2, 'viewer', 'gone@example.test', now(), 'Synthetic: left')", [C.A, gone]);
    await db.query("UPDATE admin.client_member SET display_name = 'aadmin@example.test' WHERE client_id = $1 AND user_id = $2", [C.A, U.aAdmin]);
    await db.query("UPDATE admin.client_member SET display_name = ' areq＠localhost ' WHERE client_id = $1 AND user_id = $2", [C.A, U.aReq]);
    await db.query("UPDATE admin.client_member SET display_name = 'Avery Viewer' WHERE client_id = $1 AND user_id = $2", [C.A, U.aView]);
    await db.query("UPDATE admin.client_member SET display_name = 'both@example.test' WHERE client_id = $1 AND user_id = $2", [C.B, U.both]);
    const before = { A: await names(C.A), B: await names(C.B) };

    await db.exec(MIGRATION);
    const after = { A: await names(C.A), B: await names(C.B) };
    const nameIn = (rows, user) => rows.find((r) => r.user_id === user)?.display_name;
    for (const [rows, user] of [[after.A, gone], [after.A, U.aAdmin], [after.A, U.aReq], [after.B, U.both]]) expect(nameIn(rows, user), user).toMatch(RANDOM);
    expect(nameIn(after.A, U.aView)).toBe('Avery Viewer');
    for (const [key, rows] of Object.entries(after)) {
      for (const r of rows) {
        const old = nameIn(before[key], r.user_id);
        if (old === null || !old.includes('@') && !old.includes('＠')) expect(r.display_name, r.user_id).toBe(old);
      }
      const given = rows.map((r) => r.display_name).filter((n) => n !== null);
      expect(new Set(given).size, key).toBe(given.length);
    }

    await db.exec(MIGRATION);
    expect({ A: await names(C.A), B: await names(C.B) }).toEqual(after);
  });
});
