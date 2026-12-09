import { createHash, timingSafeEqual } from "node:crypto";
import { pseudonymiseOldNotificationAddresses } from "@/lib/data/notifications";

// What the server log may say about a failure: the data function's own controlled texts, or "unexpected error".
const CONTROLLED_FAILURE = /^(pseudonymise_notification_addresses|notification_addresses_due) (failed \([0-9A-Za-z ]{1,16}\)|answered an invalid (count|value))$/;
const cronFailureText = (error: unknown): string =>
  error instanceof Error && CONTROLLED_FAILURE.test(error.message) ? error.message : "unexpected error";

// The email log's old addresses (0075, risk 32): every admin.notification_log row older than 12 months gets a stable
// pseudonym instead of its address, and its delivery error loses any address (0076). Run once a day by the server's
// timer admin-notification-privacy.timer (frontends/deploy/SERVER.md): POST with "Authorization: Bearer
// <ADMIN_CRON_SECRET>". Without ADMIN_CRON_SECRET on this server the route does not exist (404); a missing or wrong
// secret is 401. 503 when this server has no service key or its Supabase settings are incomplete (0076, ASTR8), 500
// when the database refuses or answers something that is not a count; the timer then fails and alerts. 503 in the demo
// (ADMIN_MOCK=1): it reads no database, so it never answers success (round 2, ASTR8). The server log names a failure
// by its controlled text only, never an exception's own words (round 2, ASTR13).
// Safe to run again at any time, or twice at once (ASTR4): each run does what is due, by batches (ASTR5). Answers
// {"pseudonymised": n, "more": true|false} (more: rows still due, the next run goes on), never an address.
export const dynamic = "force-dynamic";

const digest = (text: string) => createHash("sha256").update(text).digest();
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.ADMIN_CRON_SECRET?.trim();
  if (!secret) return new Response("Not found", { status: 404, headers: noStore });
  const given = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  if (!given || !timingSafeEqual(digest(given), digest(secret))) return new Response("Unauthorized", { status: 401, headers: noStore });
  try {
    const result = await pseudonymiseOldNotificationAddresses();
    if (result === "no_service_key") return Response.json({ error: "This server has no service key." }, { status: 503, headers: noStore });
    if (result === "incomplete_configuration") return Response.json({ error: "This server's Supabase configuration is incomplete." }, { status: 503, headers: noStore });
    if (result === "demo") return Response.json({ error: "This is the example workspace: it has no email log to pseudonymise." }, { status: 503, headers: noStore });
    if (result.more) console.error(`[notifications] pseudonymise: ${result.pseudonymised} rows this run, more are due (the next run goes on)`);
    return Response.json(result, { headers: noStore });
  } catch (error) {
    console.error(`[notifications] pseudonymise: failed (${cronFailureText(error)})`);
    return Response.json({ error: "Pseudonymising old notification addresses failed; see the server log." }, { status: 500, headers: noStore });
  }
}
