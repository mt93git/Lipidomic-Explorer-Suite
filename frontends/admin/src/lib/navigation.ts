import type { View } from "@/lib/models";

// `ready` marks a screen that works today; the others are placeholders rendered by the [...path] route and listed
// in the sidebar's collapsed "Coming next" group. Items are in the order of the lab's flow.
// roles: only these session roles see the item (the page itself still checks); absent = everyone in the group's view.
// inside: el href de la pantalla de tarea que enlaza a esta (auditoría A1-09 del 2026-12-04): no sale en el menú, queda a un
// clic dentro de su pantalla de tarea, y el menú marca esa pantalla como el lugar actual (aria-current="location").
export type NavItem = { label: string; href: string; phase: string; description: string; ready?: boolean; roles?: readonly string[]; inside?: string };
export type NavGroup = { title: string; audience: "all" | "staff" | "client"; items: NavItem[] };

// Tres grupos (A1-09, "The menu I would ship"): el trabajo diario, los clientes y sus personas, y los ajustes. Cada
// ajuste o paso relacionado vive dentro de su pantalla de tarea, que ya lo enlaza (lo comprueba audit-1204-menu.test.tsx).
export const navigation: NavGroup[] = [
  { title: "LAB WORK", audience: "staff", items: [
    // A3-16 (auditoría del 2026-12-04): la portada del personal, primera entrada; el Pipeline sigue a un clic como tablero.
    { label: "Home", href: "/home", phase: "Phase 1 · Wave 1", description: "What is waiting for you, what came in this week, and where to start.", ready: true },
    { label: "Pipeline", href: "/pipeline", phase: "Phase 1 · Wave 1", description: "Every client's orders, what needs you now, and each order's next gate.", ready: true },
    { label: "New order", href: "/new-order", phase: "Phase 1 · Wave 2", description: "Create an order and define its requested panel.", ready: true, inside: "/pipeline" },
    { label: "Receive shipment", href: "/receive-shipment", phase: "Phase 1 · Wave 2", description: "Record arrival, condition, and shipment contents.", ready: true },
    { label: "Receive a tube", href: "/receive", phase: "Phase 2 · Follow-up studies", description: "Read a client's patient ID from a blood tube, with its day or Day pending; no study is chosen.", ready: true },
    // 0082 (risk 16): inside Receive a tube, which links to it.
    { label: "Partner shipments", href: "/partner-shipments", phase: "Phase 2 · Follow-up studies", description: "What left for the partner centre, when and how, and the partner's confirmation of receipt.", ready: true, inside: "/receive" },
    { label: "Sample registry", href: "/sample-registry", phase: "Phase 1 · Wave 2", description: "Register samples and review their identifiers.", ready: true },
    { label: "Batch builder", href: "/batch-builder", phase: "Phase 1 · Wave 3", description: "Assemble a batch with samples, blanks, and pooled QC.", ready: true, inside: "/batch-run" },
    // After Batch builder: a sample's aliquot exists once its batch is saved.
    { label: "Storage", href: "/storage", phase: "Phase 1 · Wave 2", description: "Find each aliquot's box and position; place, move or remove aliquots.", ready: true },
    { label: "Batch run", href: "/batch-run", phase: "Phase 1 · Wave 3", description: "Export a frozen sequence and record acquisition.", ready: true },
    { label: "Ingest results", href: "/ingest-results", phase: "Phase 1 · Wave 3", description: "Accept a results file and reconcile injection names.", ready: true },
    { label: "Name dictionary", href: "/name-dictionary", phase: "Phase 1 · Wave 3", description: "Review explicit analyte name mappings.", ready: true, inside: "/ingest-results" },
    { label: "QC review", href: "/qc-review", phase: "Phase 1 · Wave 4", description: "Record sample exclusions and mark processed orders QC reviewed.", ready: true },
    { label: "Release", href: "/release", phase: "Phase 1 · Wave 4", description: "Collect signatures from two different people before release.", ready: true },
    { label: "Datasets", href: "/datasets", phase: "Phase 1 · Wave 4", description: "Find frozen dataset versions and their provenance.", ready: true, inside: "/release" },
    { label: "Release policy", href: "/release-policy", phase: "Phase 1 · Wave 4", description: "Who may sign a release and how many signatures it needs.", ready: true, inside: "/release" },
  ] },
  { title: "CLIENTS", audience: "staff", items: [
    { label: "Clients", href: "/clients", phase: "Phase 1 · Wave 2", description: "Manage client organizations and their memberships.", ready: true },
    { label: "Patients", href: "/patients", phase: "Phase 2 · Follow-up studies", description: "Each client's patients, their tubes by day and clinical status.", ready: true },
    { label: "Studies", href: "/studies", phase: "Phase 2 · Follow-up studies", description: "Each client's follow-up studies, with their orders and patients.", ready: true },
    { label: "People", href: "/people", phase: "Phase 1 · Wave 2", description: "Invite people and review their access.", ready: true },
    { label: "Roles & permissions", href: "/roles-permissions", phase: "Phase 1 · Wave 2", description: "Manage lab, project, and client roles.", ready: true, inside: "/people" },
  ] },
  { title: "SETTINGS", audience: "staff", items: [
    { label: "Instruments & panels", href: "/instruments-panels", phase: "Phase 1 · Lab setup", description: "The lab's instruments and the panels New order and Batch builder offer.", ready: true },
    { label: "Shipping instructions", href: "/shipping-instructions", phase: "Phase 1 · Client portal", description: "What clients read on an accepted request before they ship.", ready: true },
    { label: "Notifications", href: "/notifications", phase: "Phase 1 · Client portal", description: "Your email notifications, and the lab's recent sends.", ready: true },
    { label: "Audit log", href: "/audit-log", phase: "Phase 1 · Wave 2", description: "Inspect the append-only record of changes.", ready: true },
  ] },
  { title: "CLIENT PORTAL", audience: "client", items: [
    { label: "Your orders", href: "/client/home", phase: "Phase 1 · Client portal", description: "Your selected client's orders, each at its step, and the datasets released to it.", ready: true },
    { label: "Request an order", href: "/client/request-order", phase: "Phase 1 · Client portal", description: "Ask the lab for an order; it accepts or tells you why not.", ready: true, roles: ["Client admin", "Requester"] },
    { label: "Notifications", href: "/notifications", phase: "Phase 1 · Client portal", description: "The emails you get when the lab answers your request or releases a dataset.", ready: true },
  ] },
];

export function findRoute(path: string) {
  for (const group of navigation) {
    const item = group.items.find(item => item.href === path);
    if (item) return { ...item, audience: group.audience };
  }
  return null;
}

// What the sidebar shows: for lab staff, the working screens in their groups and the placeholders apart; the
// client view keeps its own items, less those its role does not use (a Viewer requests no orders).
export function sidebarNavigation(view: View, role?: string | null): { groups: NavGroup[]; comingNext: NavItem[] } {
  const groups = navigation.filter(group => group.audience === "all" || group.audience === view)
    .map(group => ({ ...group, items: group.items.filter(item => !item.inside && (!item.roles || (!!role && item.roles.includes(role)))) }));
  if (view !== "staff") return { groups, comingNext: [] };
  return {
    groups: groups.map(group => ({ ...group, items: group.items.filter(item => item.ready) })).filter(group => group.items.length > 0),
    comingNext: groups.flatMap(group => group.items.filter(item => !item.ready)),
  };
}

// Dónde está una ruta en el menú (A1-16): "page" en su propia entrada; "location" en la pantalla de tarea de una ruta que
// no sale en el menú (una pantalla con `inside`, una página de detalle como /samples/ORD044-S001 o /storage/print bajo
// la entrada cuyo href es su prefijo). Los pedidos se abren desde el Pipeline (staff) o desde Your orders (cliente), y una
// muestra desde su registro. Null cuando la ruta no tiene sitio en el menú de esa vista.
const detailHomes: Record<string, { staff: string; client?: string }> = {
  "/orders/": { staff: "/pipeline", client: "/client/home" },
  "/samples/": { staff: "/sample-registry" },
};
export function navLocation(path: string, view: View, role?: string | null): { href: string; current: "page" | "location" } | null {
  const shown = sidebarNavigation(view, role).groups.flatMap(group => group.items.map(item => item.href));
  if (shown.includes(path)) return { href: path, current: "page" };
  const inside = navigation.filter(group => group.audience === view).flatMap(group => group.items).find(item => item.href === path)?.inside;
  const detail = Object.entries(detailHomes).find(([prefix]) => path.startsWith(prefix))?.[1];
  const home = inside ?? (detail ? (view === "staff" ? detail.staff : detail.client) : undefined)
    ?? shown.filter(href => path.startsWith(`${href}/`)).sort((a, b) => b.length - a.length)[0];
  return home && shown.includes(home) ? { href: home, current: "location" } : null;
}

// "Phase 1 · Wave 2" → "Wave 2"; a plain phase has no wave tag.
export const waveTag = (phase: string): string | null => /Wave \d+/.exec(phase)?.[0] ?? null;
