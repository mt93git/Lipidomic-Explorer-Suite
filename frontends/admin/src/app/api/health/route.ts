import { getEnvironment } from "@/lib/environment";
import { createServiceClient } from "@/lib/supabase/service";

// The probe the server's auto-deploy asks after it restarts Admin (frontends/deploy/lab-autodeploy): 200 only when this
// build reads the database with its service key, so a build in the demo (ADMIN_MOCK=1, or no Supabase settings), with a
// wrong key or with the database down does not pass as "up" the way its sign-in page would. The read is one call of
// admin.clinical_sync_sources (0047): a service-role function that both databases have and that writes nothing. The
// answer carries the build's commit (NEXT_PUBLIC_BUILD_COMMIT, set by the deploy) and a status word, never what it read.
// Public like the sign-in page; the proxy refreshes no session here because none is sent.
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

export async function GET(): Promise<Response> {
  const commit = process.env.NEXT_PUBLIC_BUILD_COMMIT?.trim() || "unknown";
  if (getEnvironment().mock) return Response.json({ status: "demo", commit }, { status: 503, headers: noStore });
  const service = createServiceClient();
  if (!service) return Response.json({ status: "no-service-key", commit }, { status: 503, headers: noStore });
  try {
    const { error } = await service.rpc("clinical_sync_sources", {});
    if (error) return Response.json({ status: "database", commit }, { status: 503, headers: noStore });
  } catch (error) {
    console.error(`[health] database read failed (${error instanceof Error ? error.name : "error"})`);
    return Response.json({ status: "database", commit }, { status: 503, headers: noStore });
  }
  return Response.json({ status: "ok", commit }, { headers: noStore });
}
