// One drawn line icon per screen of the sidebar (the project owner, 2026-12-04: "deberíamos poner iconos en el menú de
// la barra lateral izquierda"). 20 × 20, 1.6 px strokes in the text colour; the label names the link, so the icon is
// hidden from screen readers. The path data is kept as strings so each drawing is one value.
export const NAV_ICONS: Record<string, string> = {
  "/home": "M3 9.5 10 3.5l7 6M5 8v8.5h10V8M8.5 16.5v-4h3v4M13 5.2V3.5h2v3.4",
  "/pipeline": "M3 4h4v12H3zM8 4h4v8H8zM13 4h4v5h-4z",
  "/new-order": "M5 2.5h7l3 3V17a.5.5 0 0 1-.5.5h-9.5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5ZM12 2.5V6h3M10 9v5M7.5 11.5h5",
  "/receive-shipment": "M3 6.5 10 3l7 3.5v7L10 17l-7-3.5zM3 6.5 10 10l7-3.5M10 10v7M6.5 4.8l7 3.5",
  "/receive": "M7 2.5h6M7.8 2.5v11.8a2.2 2.2 0 0 0 4.4 0V2.5M7.8 9.5h4.4",
  "/sample-registry": "M3 4h14v12H3zM3 8h14M3 12h14M7 4v12",
  "/batch-builder": "M3 5h14v10H3zM6.5 8.2a.01.01 0 1 0 .02 0M10 8.2a.01.01 0 1 0 .02 0M13.5 8.2a.01.01 0 1 0 .02 0M6.5 11.8a.01.01 0 1 0 .02 0M10 11.8a.01.01 0 1 0 .02 0M13.5 11.8a.01.01 0 1 0 .02 0",
  "/storage": "M4 3h12v14H4zM4 8h12M4 13h12M8.5 5.5h3M8.5 10.5h3M8.5 15.5h3",
  "/batch-run": "M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM8.3 7v6l5-3z",
  "/ingest-results": "M10 3v9M6.5 8.5 10 12l3.5-3.5M3.5 13v3.5h13V13",
  "/name-dictionary": "M4 3.5h8.5a1.5 1.5 0 0 1 1.5 1.5v12H5.5A1.5 1.5 0 0 1 4 15.5zM4 15.5A1.5 1.5 0 0 1 5.5 14H14M7.5 7h4",
  "/qc-review": "M10 2.5 16 5v5c0 3.6-2.6 6.4-6 7.5-3.4-1.1-6-3.9-6-7.5V5zM7.2 10l2 2 3.8-4",
  "/release": "M10 3.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6ZM7.5 10.2 6.5 17l3.5-2 3.5 2-1-6.8",
  "/datasets": "M10 6.5c3.6 0 6.5-1 6.5-2.25S13.6 2 10 2 3.5 3 3.5 4.25 6.4 6.5 10 6.5ZM3.5 4.25v11.5C3.5 17 6.4 18 10 18s6.5-1 6.5-2.25V4.25M3.5 10c0 1.25 2.9 2.25 6.5 2.25s6.5-1 6.5-2.25",
  "/clients": "M4 17V5.5L10 3l6 2.5V17M2.5 17h15M7.5 8h1M11.5 8h1M7.5 11h1M11.5 11h1M8.5 17v-3h3v3",
  "/patients": "M10 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM4 17c.6-3.2 3-5 6-5s5.4 1.8 6 5",
  "/studies": "M7.5 2.5h5M8.5 2.5v5L4 15.6a1.3 1.3 0 0 0 1.1 1.9h9.8a1.3 1.3 0 0 0 1.1-1.9L11.5 7.5v-5M6 12.5h8",
  "/people": "M7.5 9a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM2.5 16.5c.5-2.9 2.6-4.5 5-4.5s4.5 1.6 5 4.5M13 4a2.5 2.5 0 0 1 0 5M14.5 12.2c1.6.5 2.7 2 3 4.3",
  "/roles-permissions": "M7.5 12.5a4.5 4.5 0 1 1 3.9-2.2L17 16v1.5h-2.5V16H13v-1.5h-1.5l-.6-.6a4.5 4.5 0 0 1-3.4-1.4ZM6.5 7.5h.01",
  "/audit-log": "M3.5 10a6.5 6.5 0 1 0 1.9-4.6M3.5 3v3.5H7M10 6.5V10l2.5 1.5",
  "/release-policy": "M10 3v14M5 17h10M4 7h12M4 7l-2 5a2.5 2.5 0 0 0 4 0zM16 7l-2 5a2.5 2.5 0 0 0 4 0z",
  "/shipping-instructions": "M2.5 5h9v8h-9zM11.5 8h3l2.5 2.5V13h-5.5M5.5 15.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM14 15.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  "/instruments-panels": "M4 4v12M10 4v12M16 4v12M2.5 7h3M8.5 12h3M14.5 9h3",
  "/notifications": "M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 2h-13zM8.5 17.5h3",
  "/client/home": "M3 9.5 10 3.5l7 6M5 8v8.5h10V8M8.5 16.5v-4h3v4",
  "/client/request-order": "M17 3 3 9l5.5 2.5L11 17zM8.5 11.5 17 3",
};

export function NavIcon({ href }: { href: string }) {
  const d = NAV_ICONS[href];
  return <svg className="nav-icon" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{d ? <path d={d} /> : <circle cx="10" cy="10" r="2" />}</svg>;
}
