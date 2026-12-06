import "server-only";

type AdminEnvironment = {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  ADMIN_MOCK?: string;
};

// mock: el demo, con ADMIN_MOCK=1 o, si falta la configuración de Supabase, como respaldo. adminMock: solo ADMIN_MOCK=1
// (A3-12, revisión u20: el Member de ejemplo no existe en el respaldo). Opcional en el tipo para los dobles de los tests.
export function getEnvironment(env: AdminEnvironment = {
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  ADMIN_MOCK: process.env.ADMIN_MOCK,
}): { url: string; anonKey: string; mock: boolean; adminMock?: boolean } {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || "";
  return { url, anonKey, mock: env.ADMIN_MOCK === "1" || !url || !anonKey, adminMock: env.ADMIN_MOCK === "1" };
}
