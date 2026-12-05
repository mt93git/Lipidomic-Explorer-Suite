import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import { cookies } from "next/headers";
import { fontVariables } from "@/app/fonts";
import UpdateNotice from "@/components/update-notice";
import { themeCookie } from "@/lib/auth-cookies";
import { withBasePath } from "@/lib/base-path";
import { themeFrom } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Admin · Lipidomic Explorer", template: "%s · Lipidomic Explorer Admin" },
  description: "Lipidomic Explorer lab administration workspace.",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Light unless this browser chose Dark or System (components/theme-switch.tsx); on <html> before the first paint.
  const theme = themeFrom((await cookies()).get(themeCookie)?.value);
  // The sign-in pages' illustration (public/auth, made by scripts/auth-art.py), under this build's base path.
  const art = { "--auth-art": `url(${withBasePath("/auth/login-samples.svg")})` } as CSSProperties;
  return <html lang="en" className={fontVariables} data-theme={theme}><body style={art}><UpdateNotice />{children}</body></html>;
}
