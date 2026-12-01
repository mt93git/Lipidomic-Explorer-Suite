// One pass of the clinical workbook sync (src/lib/data/clinical-sync.ts), for the RTX's hourly systemd timer:
//   cd frontends/admin && npm run --silent sync:clinical-workbook   (vite-node, with scripts/script.config.mjs)
// The environment (the timer's EnvironmentFile) needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
// SUPABASE_SERVICE_ROLE_KEY, CLINICAL_WORKBOOK_STUDY, CLINICAL_WORKBOOK_SITE, CLINICAL_WORKBOOK_FILE_ID, the mail
// settings of the notifications, and optionally WORKBOOK_CDP_URL (default http://127.0.0.1:9334).
// Prints JSON lines (status, counts, the first 12 characters of the hash; never a workbook value) and exits with
// 0 ok or unchanged (or not configured), 2 session refused (sign in again in the RTX browser), 3 Chrome unreachable,
// 1 anything else.
import { syncOnce } from "@/lib/data/clinical-sync";

const EXIT = { off: 0, unchanged: 0, applied: 0, session_refused: 2, chrome_unreachable: 3 } as const;

try {
  const result = await syncOnce();
  process.exitCode = EXIT[result.status];
} catch (error) {
  // The name and a message that names a step or a code; the sync's own errors never carry a workbook value.
  console.log(JSON.stringify({ event: "clinical-workbook-sync", status: "error", error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "error" }));
  process.exitCode = 1;
}
