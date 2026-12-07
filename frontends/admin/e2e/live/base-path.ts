// The deployed Admin a live run drives (pilot, identity, journey). Admin's base path is a build-time setting
// (src/lib/base-path.ts): /admin on production, /admin-staging on staging, both on the same public origin. So a live run
// names the base path it targets (ADMIN_LIVE_BASE_PATH; ADMIN_JOURNEY_BASE_PATH is still read) and playwright.config.ts
// refuses to start when it would drive the production Admin (liveTargetProblem).
const env = process.env;
export const LIVE_BASE_PATH = (env.ADMIN_LIVE_BASE_PATH || env.ADMIN_JOURNEY_BASE_PATH || "").trim().replace(/\/+$/, "");
export const at = (path: string) => `${LIVE_BASE_PATH}${path}`;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A URL or path on the Admin: `${base}${path}`, path given as a regular expression source.
export const onPath = (path: string) => new RegExp(`${escape(LIVE_BASE_PATH)}${path}`);

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
// Why a live run must not start, or null. A remote origin needs an explicit base path other than production's /admin.
export function liveTargetProblem(origin: string | undefined, basePath: string): string | null {
  if (!origin) return "Set ADMIN_PILOT_BASE_URL to the origin that serves the staging Admin and Nexo.";
  let host: string;
  try { host = new URL(origin).hostname; } catch { return `ADMIN_PILOT_BASE_URL is not a URL: ${origin}`; }
  if (!basePath) return "Set ADMIN_LIVE_BASE_PATH to the staging Admin's base path (for example /admin-staging).";
  if (!basePath.startsWith("/")) return `ADMIN_LIVE_BASE_PATH must start with "/" (got ${basePath}).`;
  if (basePath === "/admin" && !LOCAL.has(host) && !host.endsWith(".localhost")) {
    return `${origin}/admin is the production Admin: live runs create users, orders and releases. Point ADMIN_LIVE_BASE_PATH at staging (for example /admin-staging).`;
  }
  return null;
}
