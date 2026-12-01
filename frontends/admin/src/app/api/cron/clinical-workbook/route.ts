import { createHash, timingSafeEqual } from "node:crypto";
import { runClinicalWorkbookCheck } from "@/lib/data/clinical-check";

// The hourly clinical workbook check (0045), for the server's hourly timer: POST with
// "Authorization: Bearer <ADMIN_CRON_SECRET>". Without ADMIN_CRON_SECRET on this server the route does not exist (404);
// a missing or wrong secret is 401. Answers whether the workbook was checked and changed, with the preview's counts
// (never a workbook value). Nothing is applied.
export const dynamic = "force-dynamic";

const digest = (text: string) => createHash("sha256").update(text).digest();
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.ADMIN_CRON_SECRET?.trim();
  if (!secret) return new Response("Not found", { status: 404, headers: noStore });
  const given = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  if (!given || !timingSafeEqual(digest(given), digest(secret))) return new Response("Unauthorized", { status: 401, headers: noStore });
  try {
    return Response.json(await runClinicalWorkbookCheck(), { headers: noStore });
  } catch (error) {
    // The message names a step or a code, never a workbook value.
    console.error(`[clinical-workbook] check failed (${error instanceof Error ? error.message : error})`);
    return Response.json({ error: "The clinical workbook check failed; see the server log." }, { status: 500, headers: noStore });
  }
}
