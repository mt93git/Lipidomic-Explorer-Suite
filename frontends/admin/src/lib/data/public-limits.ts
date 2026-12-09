import "server-only";
import { createServiceClient } from "../supabase/service";

// The public forms' limits (risk 33, 0072): admin.take_public_rate_limit counts and records an attempt in one step, in
// the database, so a restart of the Admin server does not reset them. The same limits as before: 5 an hour per IP,
// 3 a day per email, for each form. Returns true (go on) or false (limited) from the database; "unavailable" when the
// database was asked and could not record the attempt: the form then sends nothing (round 2 of the review of 0072,
// ASTR13: attempts sent during an outage would be unknown to the shared count after it, and to every other replica).
// null only when this server has no service key (no database to ask): the caller then uses this process's own counter
// (lib/access-requests.ts createRateLimiter).
export type PublicLimitAction = "access_request" | "password_reset";
export async function takePublicLimit(action: PublicLimitAction, ip: string, email: string): Promise<boolean | "unavailable" | null> {
  const service = createServiceClient();
  if (!service) return null;
  try {
    const { data, error } = await service.rpc("take_public_rate_limit", { p_action: action, p_ip: ip, p_email: email });
    if (error) throw new Error(error.message);
    return data === true;
  } catch (error) {
    console.error(`[public-limits] ${action}: the database limit was not recorded (${error instanceof Error ? error.message : error}); nothing is sent`);
    return "unavailable";
  }
}
