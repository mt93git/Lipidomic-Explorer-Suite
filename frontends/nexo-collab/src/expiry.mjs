import * as Y from 'yjs';
import { OutgoingMessage } from '@hocuspocus/server';

// Admin verifies the JWT; only its expiry is decoded here. Timers belong to one connection.
// Each revalidation (third review of 2026-12-05, finding 3): an expired or refused token closes 4401; Admin unreachable
// (admin_unavailable, or no answer at all) suspends the connection's sync and writes (`suspend`) until a revalidation
// succeeds (`resume`); any other refusal is definitive (lost scope, an unknown project, a source version the person may
// no longer have: dataset_not_found) and closes 4403.
export function watchExpiry({ token, close, revalidate, suspend = () => {}, resume = () => {}, every = 60_000 }) {
  let exp;
  try { exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp; } catch { /* old opaque test tokens */ }
  let stopped = false, suspended = false;
  let expiry;
  const stop = () => { stopped = true; clearTimeout(expiry); clearInterval(scope); };
  const refuse = (code, reason) => { if (stopped) return; stop(); close({ code, reason }); };
  const scope = setInterval(async () => {
    try {
      await revalidate();
      if (suspended && !stopped) { suspended = false; resume(); }
    } catch (e) {
      if (stopped) return;
      if (e?.reason === 'admin_auth_required') refuse(4401, 'Refresh token');
      else if (e?.reason && e.reason !== 'admin_unavailable') refuse(4403, 'No access');
      else if (!suspended) { suspended = true; suspend(); }
    }
  }, every);
  if (Number.isFinite(exp)) {
    // Long-lived tokens must not overflow Node's signed 32-bit timeout.
    const schedule = () => {
      const remaining = exp * 1000 - Date.now();
      if (remaining <= 0) { refuse(4401, 'Token expired'); return; }
      expiry = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
  }
  return stop;
}

// While Admin cannot answer a revalidation (watchExpiry's suspend and resume): nothing goes out to the connection (no
// document update, awareness or answer) and nothing it sends is applied (read-only; admission.mjs keeps it so, commits
// refuse its intents). On resume it gets the whole document as one update (idempotent for what it already had) and the
// current awareness, then the role's own read-only again.
export function holdConnection(connection) {
  const send = connection.send;
  return {
    suspend() {
      connection.context.suspended = true; connection.readOnly = true;
      connection.send = () => {};
    },
    resume() {
      if (!connection.context.suspended) return;
      delete connection.send; if (connection.send !== send) connection.send = send;
      connection.context.suspended = false;
      connection.readOnly = connection.context.identity?.role === 'viewer';
      connection.send(new OutgoingMessage(connection.messageAddress).createSyncMessage()
        .writeUpdate(Y.encodeStateAsUpdate(connection.document)).toUint8Array());
      connection.sendCurrentAwareness?.();
    },
  };
}
