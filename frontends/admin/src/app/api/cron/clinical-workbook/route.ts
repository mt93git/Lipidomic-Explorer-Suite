import { createHash, timingSafeEqual } from "node:crypto";
import { syncOnce } from "@/lib/data/clinical-sync";

// The hourly clinical workbook sync (0046), for a server timer like the results check's: POST with
// "Authorization: Bearer <ADMIN_CRON_SECRET>". Without ADMIN_CRON_SECRET on this server the route does not exist (404);
// a missing or wrong secret is 401. Runs one pass of syncOnce (lib/data/clinical-sync.ts: it reads the workbook through
// the RTX's Chrome for every client whose clinical metadata source is on, so this server must reach WORKBOOK_CDP_URL)
// and answers its status and per-client counts, never a workbook value.
// The RTX's own timer runs the same pass with scripts/sync-clinical-workbook.ts.
export const dynamic = "force-dynamic";

const digest = (text: string) => createHash("sha256").update(text).digest();
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.ADMIN_CRON_SECRET?.trim();
  if (!secret) return new Response("Not found", { status: 404, headers: noStore });
  const given = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  if (!given || !timingSafeEqual(digest(given), digest(secret))) return new Response("Unauthorized", { status: 401, headers: noStore });
  try {
    return Response.json(await syncOnce(), { headers: noStore });
  } catch (error) {
    // The message names a step or a code, never a workbook value.
    console.error(`[clinical-workbook] sync failed (${error instanceof Error ? error.message : error})`);
    return Response.json({ error: "The clinical workbook sync failed; see the server log." }, { status: 500, headers: noStore });
  }
}
