import { createHash, timingSafeEqual } from "node:crypto";
import { drainOutbox, OutboxUnconfigured } from "@/lib/data/notifications";

// The email outbox's worker (0085, risk 9), run by the server's timer every minute (frontends/deploy/notification-outbox):
// POST with "Authorization: Bearer <ADMIN_CRON_SECRET>". Without ADMIN_CRON_SECRET on this server the route does not
// exist (404); a missing or wrong secret is 401. Sends what a stopped process left in admin.notification_outbox (and
// what is due later: a grouped share email, a retry) and answers, on one line, what SQL did with the rows it took
// ({"claimed","done","retry","postponed","released","lost","failed"}; 0086, ASTR12): failed lists the rows found given
// up or expired, "<outbox id>:gave_up" or ":expired" (an id only, never personal data), and the timer alerts on them.
// 503 {"error":"incomplete_configuration"} when this server cannot reach its database (no Supabase settings, no
// service key, or the example workspace: ASTR8), never a 200 with zeros; 500 when the database refuses.
export const dynamic = "force-dynamic";

const digest = (text: string) => createHash("sha256").update(text).digest();
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.ADMIN_CRON_SECRET?.trim();
  if (!secret) return new Response("Not found", { status: 404, headers: noStore });
  const given = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  if (!given || !timingSafeEqual(digest(given), digest(secret))) return new Response("Unauthorized", { status: 401, headers: noStore });
  try {
    return Response.json(await drainOutbox({ expire: true }), { headers: noStore });
  } catch (error) {
    if (error instanceof OutboxUnconfigured) {
      console.error(`[notifications] outbox: not run (${error.message})`);
      return Response.json({ error: "incomplete_configuration" }, { status: 503, headers: noStore });
    }
    console.error(`[notifications] outbox: run failed (${error instanceof Error ? error.message : error})`);
    return Response.json({ error: "The email outbox run failed; see the server log." }, { status: 500, headers: noStore });
  }
}
