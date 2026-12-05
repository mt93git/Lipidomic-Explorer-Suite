import { BASE_PATH } from "./base-path";

// Scoped to the base path, so /admin and /admin-staging sessions on one host never mix.
export const appCookieScope = {
  path: BASE_PATH,
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
};
export const authCookieOptions = { name: "le-admin-auth", ...appCookieScope };
export const preferenceCookieOptions = {
  ...appCookieScope,
  maxAge: 60 * 60 * 24 * 30,
};
export const clientCookie = "le-admin-client";
export const viewCookie = "le-admin-demo-view";
// The colour theme picked in the top bar (lib/theme.ts); light when absent.
export const themeCookie = "le-admin-theme";
export const themeCookieOptions = { ...appCookieScope, maxAge: 60 * 60 * 24 * 365 };
export const signedOutCookie = "le-admin-demo-signed-out";
