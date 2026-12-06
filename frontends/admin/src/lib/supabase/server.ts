import "server-only";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { getEnvironment } from "../environment";
import { appCookieScope, authCookieOptions } from "../auth-cookies";

// A cookie of the session: le-admin-auth, its chunks (.0, .1, ...) and its -code-verifier.
export const isAuthCookie = (name: string) => name === authCookieOptions.name || name.startsWith(`${authCookieOptions.name}.`) || name.startsWith(`${authCookieOptions.name}-`);
export type StagedCookies = Map<string, { value: string; options: CookieOptions }>;

// staged (A3-19, revisión u21): las cookies de sesión de este cliente se quedan en ese mapa, no en el navegador, hasta
// que quien lo llama las escribe (lib/app-sign-in.ts: commitSession) o las descarta. Este cliente no lee la sesión que el
// navegador ya tenga: empieza sin sesión.
export async function createAdminClient(staged?: StagedCookies) {
  const env = getEnvironment();
  if (env.mock) return null;
  const store = await cookies();
  return createServerClient(env.url, env.anonKey, {
    db: { schema: "admin" },
    cookieOptions: authCookieOptions,
    cookies: {
      getAll: () => staged
        ? [...store.getAll().filter(cookie => !isAuthCookie(cookie.name)), ...[...staged].filter(([, cookie]) => cookie.value).map(([name, cookie]) => ({ name, value: cookie.value }))]
        : store.getAll(),
      setAll(values) {
        if (staged) {
          values.forEach(({ name, value, options }) => staged.set(name, { value, options }));
          return;
        }
        try {
          values.forEach(({ name, value, options }) => store.set(name, value, { ...options, ...appCookieScope }));
        } catch {
          // RSC reads cannot write cookies; middleware persists refreshed tokens.
        }
      },
    },
  });
}

// No session and no cookies, for the public Forgot password request: the implicit flow, so GoTrue's link carries a
// plain token hash and no PKCE code verifier is left in the requester's browser.
export function createAnonAuthClient() {
  const env = getEnvironment();
  if (env.mock) return null;
  return createClient(env.url, env.anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit" } });
}
