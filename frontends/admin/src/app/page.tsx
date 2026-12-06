import { redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/session";

export const dynamic = "force-dynamic";
export default async function Home() {
  const session = await requireWorkspace();
  // A3-16 (auditoría del 2026-12-04): el personal entra por su portada; los clientes, por la suya.
  redirect(session.view === "staff" ? "/home" : "/client/home");
}
