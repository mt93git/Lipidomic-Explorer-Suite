import type { PatientKind } from "@/lib/study-intake";

// Receive a tube remembers, in this browser, the last Patient or Donor chosen for each client (the project owner,
// 2026-12-05: "Remember last choice"). Only the kind is stored, under the client's id; nothing about a person. Read
// with useSyncExternalStore (subscribeKind, rememberedKind; null on the server), so the page renders the same on the
// server and moves to the remembered kind once in the browser. A browser that refuses storage remembers nothing.
const KEY = (client: string) => `le-receive-kind:${client}`;
const EVENT = "le-receive-kind";

export function rememberedKind(client: string): PatientKind | null {
  try {
    const value = window.localStorage.getItem(KEY(client));
    return value === "patient" || value === "donor" ? value : null;
  } catch {
    return null;
  }
}

export function rememberKind(client: string, kind: PatientKind): void {
  try {
    window.localStorage.setItem(KEY(client), kind);
    window.dispatchEvent(new Event(EVENT));
  } catch {
    // Storage refused (private mode, full): the choice is simply not remembered.
  }
}

export function subscribeKind(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(EVENT, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(EVENT, onChange); };
}
