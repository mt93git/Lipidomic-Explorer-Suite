// Screenshot capture for the 2026-12-04 UX sweep of the Admin (demo mode, synthetic data only).
// Start the dev server in demo mode on :3127, from frontends/admin:
//   ADMIN_MOCK=1 NEXT_PUBLIC_NEXO_URL=http://127.0.0.1:3120/nexo NEXT_PUBLIC_NEXO_CLIENT_ACCESS=1 npm run dev -- --port 3127
// then, from frontends/admin:
//   node ../../docs/admin/ux-sweep-20261204/capture.mjs
// Writes screenshots/<PREFIX>-<nn>-<scene>-<1440|390>.png next to this file and merges one record per capture into
// screens.json (facts measured in the page, not read off the image). <nn> is the group number, so a file keeps its
// name whichever groups run.
//   BASE=http://127.0.0.1:3110/admin     another server
//   PREFIX=after                         writes after-*.png (the same walk)
//   CHROMIUM=/path/to/chrome-headless-shell  another installed Chromium
//   ONLY=receive,clients                 runs only these groups (auth receive clients orders shipment bench release
//                                        settings client); a scene name (ONLY=receive-4-confirm) runs every group
//                                        and saves only the scenes named
// Each group opens a fresh browser context (the demo store lives per cookie), signs in and walks its pages. A step that
// fails is recorded in screens.json with "error" and the walk goes on.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const admin = path.resolve(here, "../../../frontends/admin");
const require = createRequire(path.join(admin, "package.json"));
const { chromium } = require("playwright");
// Optional: palette PNGs keep the folder small. Without sharp the captures are saved as Chromium wrote them.
let sharp = null;
try { sharp = require("sharp"); } catch { /* full-colour PNGs */ }

const BASE = process.env.BASE ?? "http://127.0.0.1:3127/admin";
const PREFIX = process.env.PREFIX ?? "current";
const ONLY = process.env.ONLY ? process.env.ONLY.split(",").map(name => name.trim()).filter(Boolean) : null;
const out = path.join(here, "screenshots");
const screensFile = path.join(here, "screens.json");
mkdirSync(out, { recursive: true });
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const slow = { timeout: 60_000 };
// A 64x24 grey synthetic image for the "Label photo" input: the demo reader never looks at it.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAYCAAAAABfI8lFAAAAH0lEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAPBlL1gAATu+7HIAAAAASUVORK5CYII=", "base64");

// The Scan barcode button appears only where the browser has BarcodeDetector (Chrome on Android). Desktop Chromium has
// none, so this stub (it never reads a code) lets the capture show the label area as a phone shows it.
const barcodeStub = () => {
  if ("BarcodeDetector" in window) return;
  window.BarcodeDetector = class { static async getSupportedFormats() { return ["code_128", "code_39", "qr_code", "data_matrix", "ean_13"]; } async detect() { return []; } };
};

// ---------------------------------------------------------------- measuring
// Facts a person meets at this width, measured in the live page. Visible = rendered, not visibility:hidden, not
// opacity 0, larger than the 1 px box of a screen-reader-only text.
function measure() {
  const shown = element => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const s = getComputedStyle(parent);
      if (s.overflow === "hidden" || s.clip !== "auto") { const r = parent.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; }
    }
    return true;
  };
  const describe = element => `${element.tagName.toLowerCase()}${element.className && typeof element.className === "string" ? "." + element.className.trim().split(/\s+/).join(".") : ""} "${(element.getAttribute("aria-label") || element.textContent || element.getAttribute("placeholder") || element.getAttribute("type") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  let smallestFontPx = null, smallestFontAt = null, smallestMainFontPx = null, smallestMainFontAt = null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || !node.textContent.trim() || seen.has(element)) continue;
    seen.add(element);
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OPTION"].includes(element.tagName) || !shown(element)) continue;
    const size = parseFloat(getComputedStyle(element).fontSize);
    if (smallestFontPx === null || size < smallestFontPx) { smallestFontPx = size; smallestFontAt = describe(element); }
    // The same inside <main>, without the top bar's ADMIN badge and the sidebar headings.
    if (element.closest("main") && (smallestMainFontPx === null || size < smallestMainFontPx)) { smallestMainFontPx = size; smallestMainFontAt = describe(element); }
  }
  const interactive = [...document.body.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex='-1'])")]
    .filter(shown);
  // smallestControlPx leaves out links inside running text (display inline), which WCAG 2.5.8 exempts.
  let smallestTapTargetPx = null, smallestTapTargetAt = null, smallestControlPx = null, smallestControlAt = null, under44 = 0;
  for (const element of interactive) {
    if (!element.matches("a[href], button, input, select, textarea, summary, [role=button]")) continue;
    const box = element.getBoundingClientRect();
    const size = Math.round(Math.min(box.width, box.height) * 10) / 10;
    if (size < 44) under44 += 1;
    if (smallestTapTargetPx === null || size < smallestTapTargetPx) { smallestTapTargetPx = size; smallestTapTargetAt = describe(element); }
    const inline = element.tagName === "A" && getComputedStyle(element).display === "inline";
    if (!inline && (smallestControlPx === null || size < smallestControlPx)) { smallestControlPx = size; smallestControlAt = describe(element); }
  }
  // A filled button: a button-like control painted with an opaque, dark or saturated fill (white and pale fills are not).
  // Controls of the dark top bar (the phone's Menu, the view switch) are not counted: they are not page actions.
  const filled = interactive.filter(element => {
    if (!element.matches("button, a, input[type=submit], input[type=button], [role=button]") || element.closest("header.topbar")) return false;
    const m = getComputedStyle(element).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
    if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) return false;
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.6;
  });
  const h1 = [...document.querySelectorAll("h1")].find(shown);
  return {
    documentWidth: document.documentElement.scrollWidth,
    documentHeight: document.documentElement.scrollHeight,
    smallestFontPx, smallestFontAt, smallestMainFontPx, smallestMainFontAt,
    smallestTapTargetPx, smallestTapTargetAt, smallestControlPx, smallestControlAt, tapTargetsUnder44: under44,
    filledButtons: filled.length,
    filledButtonLabels: filled.map(element => (element.getAttribute("aria-label") || element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40)),
    interactiveCount: interactive.length,
    h1: h1 ? h1.textContent.trim().replace(/\s+/g, " ") : null,
  };
}

// ---------------------------------------------------------------- records
const records = new Map();
if (existsSync(screensFile)) for (const item of JSON.parse(readFileSync(screensFile, "utf8"))) records.set(item.file, item);
const saveRecords = () => writeFileSync(screensFile, JSON.stringify([...records.values()].sort((a, b) => a.file.localeCompare(b.file)), null, 2) + "\n");

// CHROMIUM=<path> launches another installed Chromium when the one this Playwright expects is missing.
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
let page = null;
let group = null;
let counts = { shots: 0, errors: 0 };

const wanted = name => !ONLY || ONLY.includes(group.name) || ONLY.includes(name);
const fileOf = (name, viewport) => `${PREFIX}-${group.nn}-${name}-${viewport.width}.png`;

async function settle() {
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(250);
}
async function go(url) { await page.goto(`${BASE}${url}`, slow); await settle(); }
// The invitation token in /invite/<token> is the demo's own, but it is written as <token> all the same.
const route = () => { const url = new URL(page.url()); return (url.pathname.replace(/^\/admin/, "") + url.search).replace(/^\/invite\/[^/?]+/, "/invite/<token>"); };

async function capture(name, viewport, options = {}) {
  await page.setViewportSize(viewport);
  // The Next.js dev indicator is not part of the app. Scroll to the top: a full-page capture taken while the page is
  // scrolled paints the fixed, off-screen "Skip to content" link at the scroll offset (an artefact of the capture).
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" }).catch(() => {});
  const fullPage = options.fullPage ?? true;
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  const facts = await page.evaluate(measure);
  const file = fileOf(name, viewport);
  const buffer = await page.screenshot({ fullPage });
  writeFileSync(path.join(out, file), sharp ? await sharp(buffer).png({ palette: true, colours: 256, effort: 8 }).toBuffer() : buffer);
  const record = { file, scene: name, group: group.name, route: route(), role: group.role, viewport: `${viewport.width}x${viewport.height}`,
    fullPage, ...facts, overflowsSideways: facts.documentWidth > viewport.width };
  records.set(file, record);
  counts.shots += 1;
  console.log(`  shot ${file}  w=${facts.documentWidth}${record.overflowsSideways ? " OVERFLOW" : ""} font=${facts.smallestFontPx} tap=${facts.smallestTapTargetPx} filled=${facts.filledButtons}`);
}
function fail(name, viewports, error) {
  const message = String(error?.message ?? error).split("\n")[0].slice(0, 300);
  for (const viewport of viewports) {
    const file = fileOf(name, viewport);
    records.set(file, { file, scene: name, group: group.name, route: page ? route() : null, role: group.role, viewport: `${viewport.width}x${viewport.height}`, error: message });
  }
  counts.errors += 1;
  console.log(`  FAIL ${group.nn}-${name}: ${message}`);
}
// One scene: run its actions, then capture it at 1440 and 390 (or only the viewports given). An error is recorded
// and the walk goes on with the next scene.
async function scene(name, actions, options = {}) {
  const viewports = options.viewports ?? [DESKTOP, PHONE];
  try {
    if (actions) await actions();
    await settle();
    if (!wanted(name)) return;
    for (const viewport of viewports) await capture(name, viewport, options);
    await page.setViewportSize(DESKTOP);
  } catch (error) {
    if (wanted(name)) fail(name, viewports, error);
    await page.setViewportSize(DESKTOP).catch(() => {});
  }
}
// Fields the page marks required: dropped, so the server's own validation answers (one validation error scene).
async function submitWithoutBrowserChecks(button) {
  await page.evaluate(() => { document.querySelectorAll("[required]").forEach(el => el.removeAttribute("required")); document.querySelectorAll("form").forEach(form => form.setAttribute("novalidate", "")); });
  await button.click();
  await page.waitForTimeout(1200);
}
async function signIn(view) {
  await go("/sign-in");
  await page.getByRole("button", { name: view === "client" ? "Enter as an example client" : "Enter example workspace" }).click();
  await page.waitForURL(view === "client" ? /\/admin\/(choose-client|client\/home)/ : /\/admin\/(home|pipeline)/, slow);
  await settle();
}
async function asClient(name = /Example Cedar/) {
  await go("/choose-client");
  await page.getByRole("button", { name }).first().click();
  await page.waitForURL(/\/admin\/client\/home/, slow);
  await settle();
}
const firstHref = async (selector, fallback) => (await page.locator(selector).first().getAttribute("href", { timeout: 10_000 }).catch(() => null)) ?? fallback;
const toRoute = href => href?.replace(/^https?:\/\/[^/]+/, "").replace(/^\/admin/, "");

// ---------------------------------------------------------------- the walk
const groups = [];
const define = (nn, name, role, walk) => groups.push({ nn, name, role, walk });

define("01", "auth", "signed out", async () => {
  await scene("sign-in", () => go("/sign-in"));
  // The Email and Password fields are disabled in demo mode, so a wrong password cannot be shown (README).
  await scene("forgot-password", () => go("/forgot-password"));
  await scene("forgot-password-error", async () => {
    await page.getByLabel("Email").fill("not-an-address");
    await submitWithoutBrowserChecks(page.locator("main form button").first());
  });
  await scene("forgot-password-sent", async () => {
    await go("/forgot-password");
    await page.getByLabel("Email").fill("ada@example.test");
    await page.locator("main form button").first().click();
    await page.waitForTimeout(1500);
  });
  await scene("reset-password-expired", () => go("/reset-password"));
  await scene("reset-password", () => go("/reset-password?token_hash=synthetic_token_hash_0001&type=recovery"));
  await scene("reset-password-error", async () => {
    const fields = page.locator("main input[type=password]");
    await fields.nth(0).fill("short");
    if (await fields.count() > 1) await fields.nth(1).fill("different");
    await submitWithoutBrowserChecks(page.locator("main form button").first());
  });
  await scene("activate", () => go("/activate?token_hash=synthetic_token_hash_0002&type=recovery"));
  await scene("invite-invalid", () => go("/invite/synthetic-invalid-token"));
  await scene("request-access", () => go("/request-access"));
  await scene("request-access-errors", async () => {
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByRole("alert").first().waitFor({ timeout: 15_000 });
  });
  await scene("request-access-filled", async () => {
    await go("/request-access");
    await page.getByLabel("Full name").fill("Ada Example");
    await page.getByLabel("Work email").fill("ada@birch.example.test");
    await page.getByLabel("Organisation or lab").fill("Example Birch");
    await page.getByLabel("Type").selectOption({ index: 1 });
    await page.getByLabel("What would you like to measure?").fill("About 30 synthetic serum samples on the broad lipidome panel.");
  });
  await scene("request-access-sent", async () => {
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByRole("heading", { level: 1, name: /Request received/ }).waitFor(slow);
  });
  await scene("root", () => go("/"));
});

define("02", "receive", "lab staff (demo Operator)", async () => {
  await signIn("staff");
  // Receive a tube as it is since 2026-12-05: client, who the tube is from (Patient or Donor), the label, the day of the
  // draw, Confirm, and the finished state "Tube recorded" with "Receive the next tube".
  const confirm = () => page.getByRole("button", { name: /^Confirm/ }).first();
  const finished = () => page.getByRole("heading", { name: "Next tube" }).first();
  const typeIt = async () => {
    const button = page.getByRole("button", { name: "Type it" });
    if (await button.count() && await button.first().isVisible()) await button.first().click();
    await page.getByLabel("Label text").waitFor(slow);
  };
  await scene("receive-1-choose-client", () => go("/receive"));
  await scene("receive-2-who-is-it-from", async () => {
    // Elegir el cliente en la lista lleva a la misma dirección; se abre directamente para no depender del buscador.
    await go("/receive?client=example-cedar");
    await page.getByRole("radiogroup", { name: "Patient or donor" }).waitFor(slow);
  });
  await scene("receive-3-patient-typed", async () => {
    await page.getByRole("radiogroup", { name: "Patient or donor" }).getByRole("radio", { name: "Patient" }).check();
    await typeIt();
    await page.getByLabel("Label text").fill("SYN-005");
  });
  await scene("receive-4-day", async () => {
    await page.getByRole("button", { name: "Use this ID" }).click();
    await page.getByRole("radiogroup", { name: "Day of the draw" }).waitFor(slow);
    await page.getByLabel("Day of the visit").fill("3");
  });
  await scene("receive-5-day-error", async () => {
    await page.getByLabel("Day of the visit").fill("2.5");
    await confirm().click();
    await page.getByRole("alert").first().waitFor({ timeout: 10_000 });
  });
  await scene("receive-6-tube-recorded", async () => {
    await page.getByLabel("Day of the visit").fill("3");
    await confirm().click();
    await finished().waitFor(slow);
    await page.getByText(/Tube (recorded|saved)/).first().waitFor(slow);
  });
  await scene("receive-7-next-tube", async () => {
    await page.getByRole("button", { name: "Receive the next tube" }).click();
    await page.getByRole("radiogroup", { name: "Patient or donor" }).or(page.getByLabel("Label text")).first().waitFor(slow);
  });
  await scene("receive-8-photo-read", async () => {
    const kind = page.getByRole("radiogroup", { name: "Patient or donor" }).getByRole("radio", { name: "Patient" });
    if (await kind.count() && !(await kind.isChecked())) await kind.check();
    await page.locator("input[aria-label='Label photo']").setInputFiles({ name: "synthetic-label.png", mimeType: "image/png", buffer: PNG });
    await page.getByRole("radiogroup", { name: "Day of the draw" }).waitFor(slow);
  });
  await scene("receive-9-photo-day-pending", () => page.getByLabel(/Day pending/).check());
  await scene("receive-10-photo-recorded", async () => {
    await confirm().click();
    await finished().waitFor(slow);
  });
  await scene("receive-11-label-refused", async () => {
    await page.getByRole("button", { name: "Receive the next tube" }).click();
    const kind = page.getByRole("radiogroup", { name: "Patient or donor" }).getByRole("radio", { name: "Patient" });
    if (await kind.count() && !(await kind.isChecked())) await kind.check();
    await typeIt();
    await page.getByLabel("Label text").fill("lunch order 42");
    await page.getByRole("button", { name: "Use this ID" }).click();
    await page.getByText(/Not a sample label|Unrecognised|Found a|not a patient|No patient ID/i).first().waitFor({ timeout: 10_000 });
  });
  await scene("receive-12-label-empty", async () => {
    await page.getByLabel("Label text").fill("");
    await page.getByRole("button", { name: "Use this ID" }).click();
    await page.getByText(/empty/i).first().waitFor({ timeout: 10_000 });
  });
  await scene("receive-13-donor", async () => {
    await go("/receive?client=example-cedar");
    await page.getByRole("radiogroup", { name: "Patient or donor" }).getByRole("radio", { name: "Donor" }).check();
    await page.waitForTimeout(500);
  });
  await scene("receive-14-unknown-client", () => go("/receive?client=synthetic-unknown"));
});

define("03", "clients", "lab staff (demo Operator)", async () => {
  await signIn("staff");
  await scene("clients", () => go("/clients"));
  await scene("client-page", () => go("/clients/example-cedar"));
  await scene("client-page-other", () => go("/clients/example-atlas"));
  await scene("client-new", () => go("/clients/new"));
  await scene("client-new-error", () => submitWithoutBrowserChecks(page.locator("main form button[type=submit], main form button:not([type])").last()));
  await scene("clinical-workbook", () => go("/clients/example-cedar/clinical"));
  await scene("clinical-workbook-error", async () => {
    await page.getByLabel("Or paste the rows from Excel").fill("Name\tAge\nSomeone\t40");
    await page.getByRole("button", { name: "Preview" }).click();
    await page.waitForTimeout(2000);
  });
  await scene("clinical-workbook-preview", async () => {
    await go("/clients/example-cedar/clinical");
    await page.getByLabel("Or paste the rows from Excel").fill(["Patient ID\tAge\tSex\tDisease category\tDiagnosis\tHospitalized\tCare level",
      "SYN-001\t54\tF\tSynthetic category A\tSynthetic diagnosis\tNo\tWard", "SYN-002\t61\tM\tSynthetic category B\tSynthetic diagnosis\tNo\tWard"].join("\n"));
    await page.getByRole("button", { name: "Preview" }).click();
    await page.getByRole("button", { name: "Apply" }).waitFor({ timeout: 20_000 });
  });
  await scene("clinical-workbook-applied", async () => {
    await page.getByRole("button", { name: "Apply" }).click();
    await page.waitForTimeout(2500);
  });
  await scene("patient", () => go("/patients/SYN-001?client=example-cedar"));
  // A sample link of the patient's timeline (seeded study samples); in demo mode it answers Page not found.
  await scene("patient-sample-link", async () => {
    await go("/patients/SYN-001?client=example-cedar");
    await go(toRoute(await firstHref("main a[href*='/samples/']", null)));
  });
  await scene("patient-not-found", () => go("/patients/SYN-999?client=example-cedar"));
  await scene("study", () => go("/studies/STD001"));
  await scene("study-second", () => go("/studies/STD002"));
  await scene("study-clinical", () => go("/studies/STD001/clinical"));
  await scene("study-patient", () => go("/studies/STD001/patients/SYN-001"));
  await scene("study-receive", () => go("/studies/STD001/receive"));
  await scene("people", () => go("/people"));
  await scene("people-review-request", async () => {
    await page.getByRole("button", { name: /^Review / }).first().click();
    await page.getByRole("button", { name: "Approve and create invitation link" }).waitFor({ timeout: 15_000 });
  });
  await scene("people-invitation-link", async () => {
    await page.getByRole("button", { name: "Approve and create invitation link" }).click();
    await page.getByLabel("Invitation link").first().waitFor(slow);
  });
  // The other end of the link: where the invited person sets a password.
  await scene("invite", async () => {
    const link = await page.getByLabel("Invitation link").first().inputValue();
    await page.goto(link, slow);
  });
  await scene("notifications", () => go("/notifications"));
});

define("04", "orders", "lab staff (demo Operator)", async () => {
  await signIn("staff");
  await scene("pipeline", () => go("/pipeline"));
  await scene("pipeline-empty", () => go("/pipeline?q=nothing-here-zzz"));
  await scene("order-blocked", () => go("/orders/ORD041"));
  await scene("order-released", () => go("/orders/ORD040"));
  await scene("order-in-study", () => go("/orders/ORD044"));
  await scene("order-not-found", () => go("/orders/ORD999"));
  await scene("new-order", () => go("/new-order"));
  // The wizard's next button sits in the page heading; it checks the step before moving on.
  await scene("new-order-error", () => page.locator(".heading-actions button.button:not(.secondary)").first().click());
  await scene("new-order-draft-saved", async () => {
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.locator("p.notice").first().waitFor({ timeout: 15_000 });
  });
  await scene("not-found", () => go("/no-such-page"));
  await scene("menu-open", async () => {
    await go("/pipeline");
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(200);
    await page.getByRole("button", { name: "Menu" }).click();
    await page.waitForTimeout(300);
  }, { viewports: [PHONE], fullPage: false });
  await scene("menu-open-full", null, { viewports: [PHONE] });
});

define("05", "shipment", "lab staff (demo Operator)", async () => {
  await signIn("staff");
  await scene("receive-shipment", () => go("/receive-shipment"));
  await scene("receive-shipment-filled", async () => {
    await go("/receive-shipment?order=ORD042");
    await page.getByLabel("Carrier").fill("Synthetic Courier");
    await page.getByLabel("Tracking number").fill("SYN 0000 0001");
    await page.getByRole("radio", { name: /^Intact and cold/ }).check();
    await page.getByLabel("Boxes").fill("1");
  });
  await scene("receive-shipment-error", async () => {
    await page.getByLabel("Boxes").fill("-2");
    await submitWithoutBrowserChecks(page.getByRole("button", { name: "Record arrival" }));
  });
  await scene("receive-shipment-saved", async () => {
    await go("/receive-shipment?order=ORD042");
    await page.getByLabel("Carrier").fill("Synthetic Courier");
    await page.getByLabel("Tracking number").fill("SYN 0000 0001");
    await page.getByRole("radio", { name: /^Intact and cold/ }).check();
    await page.getByLabel("Boxes").fill("1");
    await page.getByRole("button", { name: "Record arrival" }).click();
    await page.waitForURL(/\/sample-registry\?order=ORD042&received=/, slow);
  });
  await scene("receive-shipment-labels", () => go("/receive-shipment/labels"));
  await scene("sample-registry", () => go("/sample-registry"));
  await scene("sample-registry-errors", async () => {
    await go("/sample-registry?order=ORD042");
    await page.getByLabel("Paste from Excel").fill(["FullName\tGroup1Term\tGroup2Term\tReplicateTerm\tPatientTerm\tTimePointTerm",
      "Ctrl_1\tControl\tWildType\t1\tP01\t0h", "Ctrl_1\tControl\tWildType\t2\tP02\t0h", "\tTreated\tWildType\t1\tP03\t24h"].join("\n"));
    await page.getByRole("button", { name: "Add rows" }).click();
  });
  await scene("sample-registry-saved", async () => {
    await page.getByLabel("Row 2 FullName").fill("Ctrl_2");
    await page.getByLabel("Row 3 FullName").fill("Trt_1");
    await page.getByRole("button", { name: /^Save \d+ valid row/ }).click();
    await page.waitForURL(/saved=/, { timeout: 20_000 }).catch(() => page.waitForTimeout(2000));
  });
  // ORD042 now has registered samples, so Batch builder has something to plan.
  await scene("batch-builder-filled", () => go("/batch-builder"));
  // Preview with no sample and no panel chosen: the page lists what is missing.
  await scene("batch-builder-error", async () => {
    await submitWithoutBrowserChecks(page.getByRole("button", { name: "Preview sequence" }));
  });
  await scene("batch-builder-preview", async () => {
    await go("/batch-builder");
    await page.getByRole("link", { name: "Select all", exact: true }).click();
    await page.waitForURL(/batch-builder\?order=/, slow);
    await settle();
    await page.getByLabel("Panel", { exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Preview sequence" }).click();
    await page.getByRole("button", { name: "Save planned batch" }).waitFor(slow);
  });
  await scene("batch-builder-saved", async () => {
    const before = page.url();
    await page.getByRole("button", { name: "Save planned batch" }).click();
    await page.waitForURL(url => url.toString() !== before, slow);
  });
  await scene("batch-run-filled", () => go("/batch-run"));
  await scene("batch-run-detail", async () => {
    const href = await firstHref("main a[href*='/batch-run/']", null);
    if (!href) throw new Error("No batch on Batch run after saving one");
    await go(toRoute(href));
  });
  await scene("sample", async () => {
    await go("/sample-registry?order=ORD042");
    const href = await firstHref("main a[href*='/samples/']", null);
    if (!href) throw new Error("No sample link on the registry of ORD042");
    await go(toRoute(href));
  });
});

define("06", "bench", "lab staff (demo Operator)", async () => {
  await signIn("staff");
  await scene("storage", () => go("/storage"));
  await scene("storage-print", () => go("/storage/print"));
  await scene("batch-builder-empty", () => go("/batch-builder"));
  await scene("batch-run", () => go("/batch-run"));
  await scene("ingest-results", () => go("/ingest-results"));
  await scene("ingest-results-summary", async () => {
    await page.getByRole("combobox", { name: "Order", exact: true }).selectOption({ label: "ORD041 · registered" });
    const source = readFileSync(path.join(admin, "e2e/fixtures/sciex-synthetic.txt"), "utf8");
    await page.getByLabel("SCIEX OS results TXT").setInputFiles({ name: "synthetic.txt", mimeType: "text/plain", buffer: Buffer.from(source) });
    const version = page.getByLabel("SCIEX OS version");
    if (await version.count()) await version.fill("3.1.0");
    await page.getByRole("button", { name: "Parse file" }).click();
    await page.getByRole("button", { name: "Accept", exact: true }).waitFor(slow);
  });
  await scene("ingest-results-accepted", async () => {
    const reason = page.getByLabel("Override reason");
    if (await reason.count()) await reason.fill("Synthetic review for the demo.");
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Processed" }).waitFor(slow);
  });
  await scene("name-dictionary", () => go("/name-dictionary"));
  await scene("qc-review", () => go("/qc-review"));
});

define("07", "release", "lab staff (demo Operator)", async () => {
  await signIn("staff");
  await scene("release", () => go("/release"));
  await scene("release-built", async () => {
    await page.getByRole("row", { name: /ORD048/ }).getByRole("button", { name: /^Build dataset/ }).click();
    await page.waitForURL(/\/release\/[0-9a-f-]{36}/, slow);
  });
  // Example workspace: each Sign button acts as that demo person.
  await scene("release-signed", async () => {
    await page.getByRole("button", { name: "Sign", exact: true }).first().click();
    await page.getByText(/1 of 2/).first().waitFor(slow);
  });
  await scene("release-released", async () => {
    await page.getByRole("button", { name: "Sign", exact: true }).first().click();
    await page.getByText(/2 of 2/).first().waitFor(slow);
    await settle();
    await page.getByRole("button", { name: /^Release/ }).first().click();
    await page.waitForURL(/released=1/, { timeout: 20_000 }).catch(() => page.waitForTimeout(2000));
  });
  await scene("release-withdraw-error", () => submitWithoutBrowserChecks(page.getByRole("button", { name: /^Withdraw/ }).first()));
  await scene("release-withdrawn", async () => {
    await page.getByRole("textbox", { name: /Reason/ }).first().fill("Synthetic: wrong metadata.");
    await page.getByRole("button", { name: /^Withdraw/ }).first().click();
    await page.waitForURL(/withdrawn=1/, { timeout: 20_000 }).catch(() => page.waitForTimeout(2000));
  });
  await scene("datasets", () => go("/datasets"));
  await scene("datasets-empty", () => go("/datasets?q=nothing-here-zzz"));
  await scene("audit-log", () => go("/audit-log"));
  await scene("audit-log-empty", () => go("/audit-log?order=ORD999"));
});

define("08", "settings", "lab staff (demo Operator; Owner actions through Act as (demo))", async () => {
  await signIn("staff");
  await scene("roles-permissions", () => go("/roles-permissions"));
  await scene("release-policy", () => go("/release-policy"));
  await scene("shipping-instructions", () => go("/shipping-instructions"));
  await scene("shipping-instructions-saved", async () => {
    await page.getByLabel("Instructions clients read").fill("Ship on dry ice, Monday to Wednesday, to the Example Lab receiving desk.");
    await page.getByRole("button", { name: "Save instructions" }).click();
    await page.getByRole("status").filter({ hasText: /saved/i }).first().waitFor(slow);
  });
  await scene("instruments-panels", () => go("/instruments-panels"));
});

define("09", "client", "client user (demo Requester at Example Cedar, Viewer at Example Harbor)", async () => {
  await signIn("client");
  await scene("choose-client", () => go("/choose-client"));
  await scene("client-home", () => asClient());
  await scene("client-menu-open", async () => {
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(200);
    await page.getByRole("button", { name: "Menu" }).click();
    await page.waitForTimeout(300);
  }, { viewports: [PHONE], fullPage: false });
  await scene("client-order", () => go("/orders/ORD042"));
  await scene("client-order-in-analysis", () => go("/orders/ORD044"));
  await scene("client-order-released", () => go("/orders/ORD040"));
  await scene("client-order-other-client", () => go("/orders/ORD041"));
  await scene("client-request-order", () => go("/client/request-order"));
  await scene("client-request-order-errors", async () => {
    await page.getByLabel("Expected samples", { exact: true }).fill("-3");
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByRole("alert").first().waitFor({ timeout: 15_000 });
  });
  await scene("client-request-order-filled", async () => {
    await go("/client/request-order");
    await page.getByLabel("Title", { exact: true }).fill("Plasma lipidome, synthetic diet study");
    await page.getByLabel("Matrix", { exact: true }).fill("Plasma");
    await page.getByLabel("Expected samples", { exact: true }).fill("24");
    await page.getByLabel("Notes", { exact: true }).fill("Two synthetic groups of 12, 50 uL per tube.");
  });
  await scene("client-request-order-sent", async () => {
    await page.getByRole("button", { name: "Send request" }).click();
    await page.waitForURL(/requested=ORD\d+/, slow);
  });
  await scene("client-notifications", () => go("/notifications"));
  await scene("client-home-viewer", () => asClient(/Example Harbor/));
  await scene("client-request-order-viewer", () => go("/client/request-order"));
});

// ONLY: group names run those groups; a scene name runs every group and saves only the scenes named.
const groupNames = new Set(groups.map(item => item.name));
const run = !ONLY || ONLY.some(name => !groupNames.has(name)) ? groups : groups.filter(item => ONLY.includes(item.name));

const started = Date.now();
for (const item of run) {
  group = item;
  console.log(`group ${item.nn} ${item.name} (${item.role})`);
  const context = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await context.addInitScript(barcodeStub);
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  try { await item.walk(); } catch (error) { fail("group", [DESKTOP], error); }
  await context.close();
  saveRecords();
  console.log(`group ${item.nn} ${item.name} done, ${Math.round((Date.now() - started) / 1000)} s so far`);
}
await browser.close();
saveRecords();
console.log(JSON.stringify({ shots: counts.shots, failedScenes: counts.errors, records: records.size }));
