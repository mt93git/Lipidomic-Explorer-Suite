import { mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { PANEL } from "./journey-run.mjs";
import { resultsForBatch } from "./pilot-results.mjs";
import { followupDays, followupPatients, followupVisits, resultsForFollowup } from "./followup-results";

const clientName = "Pilot Simulation Client (synthetic)";
const studyCode = "STD001";
const studyTitle = "Synthetic follow-up study (staging demo)";
const orderTitle = "Synthetic follow-up plasma and Atlas (staging demo)";
const checkpointName = "Synthetic follow-up (staging demo)";
const admin = "/admin-staging";
const nexo = "/nexo-staging";
const slow = { timeout: 45_000 };
const desktop = { width: 1440, height: 900 };
const sizes = { desktop, mobile: { width: 390, height: 844 } };
const matrices = [
  { label: "Plasma", suffix: "PLASMA" },
  { label: "Neutrophils (live)", suffix: "ATLAS" },
] as const;
const samplePlan = matrices.flatMap(({ label, suffix }) => followupVisits.map(visit => ({
  ...visit, matrix: label, name: `${visit.patient}-D${visit.day}-${suffix}`,
})));
type Persona = { email: string; password: string; name: string };

test.skip(process.env.ADMIN_E2E_FOLLOWUP !== "1", "Run with followup-staging.config.ts and the staging launcher");

function settings() {
  const { FOLLOWUP_STAGING_ORIGIN, ADMIN_JOURNEY_CREDENTIALS, FOLLOWUP_STAGING_SHOTS } = process.env;
  const url = new URL(FOLLOWUP_STAGING_ORIGIN ?? "https://missing.invalid");
  if (!FOLLOWUP_STAGING_ORIGIN || url.protocol !== "https:" || url.origin !== FOLLOWUP_STAGING_ORIGIN) {
    throw new Error("Set FOLLOWUP_STAGING_ORIGIN to the HTTPS staging origin");
  }
  if (!ADMIN_JOURNEY_CREDENTIALS || !FOLLOWUP_STAGING_SHOTS || !isAbsolute(FOLLOWUP_STAGING_SHOTS)) {
    throw new Error("Set ADMIN_JOURNEY_CREDENTIALS and an absolute FOLLOWUP_STAGING_SHOTS directory");
  }
  const creds = JSON.parse(readFileSync(ADMIN_JOURNEY_CREDENTIALS, "utf8")) as { paula: Persona; steph: Persona };
  for (const persona of [creds.paula, creds.steph]) {
    if (!persona?.password || !persona.email?.endsWith("@admin-staging.test") || !persona.name?.endsWith("(simulated)")) {
      throw new Error("The follow-up requires the staging demo staff credentials");
    }
  }
  if (creds.paula.email === creds.steph.email) throw new Error("Use two distinct demo signers");
  return { origin: url.origin, evidence: FOLLOWUP_STAGING_SHOTS, ...creds };
}

type Settings = ReturnType<typeof settings>;

async function stagingOnly(context: BrowserContext, origin: string) {
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (route.request().isNavigationRequest() && (url.origin !== origin ||
      ![admin, nexo].some(prefix => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)))) {
      return route.abort();
    }
    return route.continue();
  });
}

async function signIn(page: Page, origin: string, persona: Persona) {
  try {
    await page.goto(`${origin}${admin}/sign-in`);
    await page.getByLabel("Email").fill(persona.email);
    await page.getByLabel("Password", { exact: true }).fill(persona.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/admin-staging\/pipeline$/, slow);
  } catch {
    throw new Error("Staging sign-in failed for a demo persona. Check the staging journey credentials.");
  }
}

async function shot(page: Page, evidence: string, name: string, options: { focus?: () => Promise<void>; viewport?: boolean; mask?: Locator[]; style?: string } = {}) {
  for (const [folder, viewport] of Object.entries(sizes)) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.fonts.ready);
    await options.focus?.();
    const directory = join(evidence, folder);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, `${name}.png`);
    const mask = [page.locator('input[type="password"], input[name="code"], input[autocomplete="one-time-code"], input[readonly][id$="-link"]'), ...options.mask ?? []];
    // Keep the CSS viewport width even when a table has horizontal overflow.
    const height = options.viewport ? viewport.height : await page.evaluate(() => document.documentElement.scrollHeight);
    await page.screenshot({ path, mask, style: options.style, animations: "disabled", fullPage: !options.viewport, clip: { x: 0, y: 0, width: viewport.width, height } });
  }
  await page.setViewportSize(desktop);
}

async function ensureClient(page: Page, origin: string) {
  await page.goto(`${origin}${admin}/clients`);
  await expect(page.getByRole("heading", { name: "Clients", level: 1 })).toBeVisible(slow);
  const active = page.getByRole("table", { name: "Active clients" }).getByRole("link", { name: clientName, exact: true });
  if (await active.count()) {
    await expect(active).toHaveCount(1);
    await active.click();
  } else {
    const archived = page.getByRole("table", { name: "Archived clients", includeHidden: true }).getByRole("link", { name: clientName, exact: true, includeHidden: true });
    await expect(archived, "An archived client requires review before creating a namesake").toHaveCount(0);
    await page.getByRole("link", { name: "New client", exact: true }).click();
    await page.getByLabel("Client name").fill(clientName);
    await page.getByRole("button", { name: "Create client" }).click();
  }
  await expect(page.getByRole("heading", { name: clientName, level: 1 })).toBeVisible(slow);
  const clientPath = new URL(page.url()).pathname;
  if (await page.getByTestId("nexo-state").textContent() === "Off") {
    await page.getByRole("button", { name: "Turn Nexo access on" }).click();
  }
  await expect(page.getByTestId("nexo-state")).toHaveText("On", slow);
  return clientPath;
}

async function ensureOrder(page: Page, origin: string, clientPath: string) {
  const clientId = decodeURIComponent(clientPath.split("/").at(-1)!);
  await page.goto(`${origin}${admin}/studies/${studyCode}`);
  const study = page.getByRole("heading", { name: studyCode, level: 1 });
  await expect(study.or(page.getByText("This page could not be found.", { exact: true }))).toBeVisible(slow);
  const studyExists = await study.isVisible();
  let previousOrder: string | null = null;
  if (studyExists) {
    const tubeLink = page.locator(".page-heading").getByRole("link", { name: "Receive a tube" });
    await expect(tubeLink).toHaveAttribute("href", `${admin}/receive?client=${encodeURIComponent(clientId)}`);
    const linkedOrders = page.locator(".page-heading").getByRole("link", { name: /^ORD\d+$/ });
    const linked = await linkedOrders.allTextContents();
    expect(linked.length, "STD001 already has additional order data").toBeLessThanOrEqual(1);
    previousOrder = linked[0] ?? null;
  }

  await page.goto(`${origin}${clientPath}`);
  await expect(page.getByRole("heading", { name: clientName, level: 1 })).toBeVisible(slow);
  const order = page.getByRole("table", { name: "Client orders" }).locator(`a[title="${orderTitle}"]`);
  if (previousOrder) {
    await expect(order).toHaveAttribute("href", `${admin}/orders/${previousOrder}`);
  }
  if (await order.count()) {
    await expect(order).toHaveCount(1);
    await order.click();
  } else {
    await page.locator('a[href*="/new-order?client="]').click();
    await page.getByLabel("Order title").fill(orderTitle);
    await page.getByRole("button", { name: "2 Service" }).click();
    await page.getByLabel("Panel", { exact: true }).selectOption({ label: PANEL });
    await page.getByLabel("Sample matrix").selectOption("Plasma");
    await page.getByLabel("Number of samples").fill(String(samplePlan.length));
    await page.getByLabel("Study design").selectOption("Time course");
    await page.getByRole("button", { name: "4 Review & quote" }).click();
    await page.getByRole("button", { name: "Place order" }).click();
    await expect(page).toHaveURL(/\?created=ORD\d+$/, slow);
    const created = new URL(page.url()).searchParams.get("created");
    await page.goto(`${origin}${admin}/orders/${created}`);
  }
  await expect(page.getByRole("heading", { name: /^ORD\d+$/, level: 1 })).toBeVisible(slow);
  await expect(page.locator(".page-heading")).toContainText(orderTitle);
  const code = (await page.getByRole("heading", { name: /^ORD\d+$/, level: 1 }).textContent())!.trim();
  const group = page.getByRole("group", { name: "Study", exact: true });
  if (!(await group.getByRole("link", { name: studyCode, exact: true }).count())) {
    await group.locator("summary").click();
    if (studyExists) {
      const choice = group.getByLabel("One of the client's studies");
      const id = await choice.getByRole("option", { name: new RegExp(`^${studyCode} · `) }).getAttribute("value");
      await choice.selectOption(id!);
    } else {
      await group.getByLabel("Or a new study").fill(studyTitle);
    }
    await group.getByRole("button", { name: "Add to study" }).click();
  }
  await expect(group.getByRole("link", { name: studyCode, exact: true })).toBeVisible(slow);
  const review = page.getByRole("region", { name: "Accept this request?" });
  if (await review.isVisible()) {
    await review.getByLabel("Panel", { exact: true }).selectOption({ label: PANEL });
    await review.getByRole("button", { name: "Accept request" }).click();
    await expect(page).toHaveURL(/\?answered=accepted$/, slow);
  }
  return code;
}

async function receiveTubes(page: Page, origin: string, code: string) {
  await page.goto(`${origin}${admin}/studies/${studyCode}`);
  await page.locator(".page-heading").getByRole("link", { name: "Receive a tube" }).click();
  const label = page.getByRole("region", { name: "Tube label" });
  await expect(label).toBeVisible(slow);
  await label.getByLabel("Arrived with order").selectOption(code);
  for (const { patient, day } of followupVisits) {
    await label.getByLabel("Label text").fill(patient);
    await label.getByRole("button", { name: "Use this ID" }).click();
    await label.getByLabel("Day of the visit").fill(String(day));
    // A draw already received is said before Confirm (U2): a rerun skips it, so the seed adds no tube twice.
    if (await label.getByText(/^Already received/).waitFor({ timeout: 2_000 }).then(() => true, () => false)) {
      await label.getByRole("button", { name: "Type it" }).click();
      continue;
    }
    // Step 4 (0065): Confirm waits for the tube's conditions.
    await label.getByLabel("Conditions", { exact: true }).fill("Vehicle");
    // Confirm repeats what it records ("Confirm SYN-901 · D7"); on desktop it sits in Ready to save, beside the label.
    await page.getByRole("button", { name: `Confirm ${patient} · D${day}`, exact: true }).click();
    // Receive a tube ends in its finished state: "Tube saved" with what was recorded, then "Receive the next tube"
    // brings the label field back for the next reception.
    const done = label.getByRole("region", { name: /^Recorded tube / });
    await expect(done.getByRole("heading", { name: "Tube saved" })).toBeVisible(slow);
    await expect(done.getByText(patient, { exact: true })).toBeVisible();
    await expect(done.getByText("Day", { exact: true }).locator("xpath=following-sibling::dd")).toHaveText(String(day));
    await done.getByRole("button", { name: "Receive the next tube" }).click();
    await expect(label.getByLabel("Label text")).toBeVisible(slow);
  }
}

async function registerSamples(page: Page, origin: string, code: string) {
  const registry = `${origin}${admin}/sample-registry?order=${code}`;
  await page.goto(registry);
  await expect(page.getByRole("heading", { name: new RegExp(`^(?:Sample registry|Register samples) · ${code}$`), level: 1 })).toBeVisible(slow);
  if (await page.getByRole("link", { name: "Receive its shipment" }).isVisible()) {
    await page.getByRole("link", { name: "Receive its shipment" }).click();
    await page.getByLabel("Carrier").fill("Synthetic carrier");
    await page.getByLabel("Tracking number").fill("SYN-FOLLOWUP");
    await page.getByRole("radio", { name: /^Intact and cold/ }).check();
    await page.getByLabel("Boxes").fill("1");
    await page.getByRole("button", { name: "Record arrival" }).click();
    await expect(page).toHaveURL(/\/sample-registry\?.*&received=/, slow);
  }
  const table = page.getByRole("table", { name: "Registered samples" });
  const savedNames = () => table.locator("tbody tr td:nth-child(2)").allTextContents();
  const existing = await savedNames();
  expect(existing.every(name => samplePlan.some(sample => sample.name === name)), "The order contains samples outside this synthetic plan").toBe(true);
  const missing = samplePlan.filter(sample => !existing.includes(sample.name));
  if (missing.length) {
    const header = ["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "Client ID", "Matrix"];
    const lines = missing.map(sample => [sample.name, "Synthetic", sample.matrix === "Plasma" ? "Plasma" : "Atlas", "1", sample.patient, `D${sample.day}`, sample.name, sample.matrix]);
    await page.getByLabel("Paste from Excel").fill([header, ...lines].map(line => line.join("\t")).join("\n"));
    await page.getByRole("button", { name: "Add rows" }).click();
    await page.getByRole("button", { name: `Save ${missing.length} valid rows` }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]saved=${missing.length}(?:&|$)`), slow);
  }
  await expect(table.locator("tbody tr")).toHaveCount(samplePlan.length, slow);
  const entries = await table.locator("tbody tr").evaluateAll(rows => Object.fromEntries(rows.map(row => [
    row.querySelector("td:nth-child(2)")!.textContent, row.querySelector("td:first-child a")!.textContent,
  ])));
  return samplePlan.filter(sample => sample.matrix === "Plasma").map(sample => ({ ...sample, code: entries[sample.name] }));
}

async function orderStage(page: Page, origin: string, code: string) {
  await page.goto(`${origin}${admin}/orders/${code}`);
  await expect(page.getByRole("heading", { name: code, level: 1 })).toBeVisible(slow);
  return (await page.locator('.step[aria-current="step"] .step-name').allTextContents())[0] ?? "Released";
}

async function batchAndIngest(page: Page, origin: string, code: string, plasma: Awaited<ReturnType<typeof registerSamples>>) {
  const stage = await orderStage(page, origin, code);
  if (["Processed", "QC reviewed", "Excel built", "Released"].includes(stage)) return;

  const openBatch = async () => {
    await page.goto(`${origin}${admin}/batch-run`);
    await expect(page.getByRole("heading", { name: "Batch run", level: 1 })).toBeVisible(slow);
    const links = await page.getByRole("table", { name: "Batches" }).getByRole("row")
      .filter({ has: page.getByRole("cell", { name: PANEL, exact: true }) })
      .getByRole("link", { name: /^B\d+[-]\d+$/ }).evaluateAll(anchors => anchors.map(anchor => (anchor as HTMLAnchorElement).href));
    for (const link of links) {
      await page.goto(link);
      const orders = page.getByText(/Orders in this batch:/);
      await expect(orders).toBeVisible(slow);
      if (await orders.getByRole("link", { name: code, exact: true }).count()) {
        await expect(orders.getByRole("link")).toHaveCount(1);
        return true;
      }
    }
    return false;
  };

  if (["Registered", "Extracted"].includes(stage) || !(await openBatch())) {
    await page.goto(`${origin}${admin}/batch-builder`);
    const picker = page.getByRole("region", { name: "Choose the samples" });
    const group = picker.getByRole("group", { name: new RegExp(`^${code} · `) });
    for (const sample of plasma) await group.getByRole("checkbox", { name: `${sample.name} ${sample.code}`, exact: true }).check();
    await expect(picker.getByRole("checkbox", { checked: true })).toHaveCount(plasma.length);
    await page.getByLabel("Panel", { exact: true }).selectOption({ label: PANEL });
    await page.getByLabel("Blanks at start").fill("1");
    await page.getByLabel("Blanks between samples").fill("0");
    await page.getByLabel("After every (samples)").fill("0");
    await page.getByLabel("Pooled QC every").fill("10");
    await page.getByLabel("Pooled QC at the end").check();
    await page.getByLabel("Blank after every QC").uncheck();
    await page.getByLabel("Randomize the sample order").check();
    await page.getByLabel("Seed").fill(`followup-${code}`);
    await page.getByRole("button", { name: "Preview sequence" }).click();
    const preview = page.getByRole("table", { name: "Sequence preview" });
    await expect(preview).toBeVisible(slow);
    for (const sample of plasma) await expect(preview.getByRole("cell", { name: sample.code, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save planned batch" }).click();
    await expect(page).toHaveURL(/\/batch-run\/B\d+-\d+\?saved=1$/, slow);
  }

  async function download(name: string) {
    const link = page.getByRole("link", { name, exact: true });
    const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
    return readFileSync((await file.path())!, "utf8");
  }
  const sequence = await download("Download sequence CSV");
  const benchSheet = await download("Download bench sheet CSV");
  const controlCount = (kind: string) => sequence.split(/\r?\n/).filter(line => line.includes(`,${kind},`)).length;
  const blanks = Array.from({ length: controlCount("Blank") }, (_, i) => `BLANK${i + 1}`);
  const pooled = Array.from({ length: controlCount("Quality Control") }, (_, i) => `QC${i + 1}`);
  expect(blanks).toHaveLength(1);
  expect(pooled.length).toBeGreaterThanOrEqual(3);
  const fixture = resultsForFollowup(plasma.map(sample => ({ ...sample, code: sample.name })), { blanks, pooled });
  const results = resultsForBatch({ fixture, sequence, benchSheet });
  expect([...results.unknownNames].sort()).toEqual(plasma.map(sample => sample.code).sort());

  const exportButton = page.getByRole("button", { name: "Mark exported" });
  if ((await exportButton.count()) && await exportButton.isEnabled()) {
    await exportButton.click();
    await expect(page).toHaveURL(/\?exported=1$/, slow);
  }
  const acquireButton = page.getByRole("button", { name: "Mark acquired" });
  if ((await acquireButton.count()) && await acquireButton.isEnabled()) {
    await acquireButton.click();
    await expect(page).toHaveURL(/\?acquired=1$/, slow);
  }

  await page.goto(`${origin}${admin}/ingest-results`);
  // Since 0072-0074 (W4b) each option also names its batch ("ORD765 · acquired · B2026-383"): pick the order's
  // acquired option whatever batch follows.
  {
    const order = page.getByRole("combobox", { name: "Order", exact: true });
    const value = await order.locator("option", { hasText: `${code} · acquired` }).first().getAttribute("value");
    await order.selectOption(value ?? "");
  }
  await page.getByLabel("SCIEX OS results TXT").setInputFiles({
    name: `${code}-synthetic-followup.txt`, mimeType: "text/plain", buffer: Buffer.from(results.text),
  });
  await page.getByLabel("SCIEX OS version").fill("3.4.5 (synthetic)");
  await page.getByLabel("Processing method").fill("Synthetic follow-up plasma peak areas");
  await page.getByRole("button", { name: "Parse file" }).click();
  await expect(page.getByRole("region", { name: "Parse summary" })).toBeVisible(slow);
  const accept = page.getByRole("button", { name: "Accept", exact: true });
  await expect(accept).toBeEnabled(slow);
  await accept.click();
  await expect(page.getByRole("status").filter({ hasText: `Results accepted for ${code}.` })).toBeVisible(slow);
}

async function reviewQc(page: Page, origin: string, code: string) {
  if (await orderStage(page, origin, code) !== "Processed") return;
  await page.goto(`${origin}${admin}/qc-review?order=${code}`);
  const review = page.getByRole("region", { name: "QC reviewed" });
  await review.locator("summary", { hasText: "Mark QC reviewed" }).click();
  await review.getByRole("button", { name: "Yes, mark QC reviewed" }).click();
  await expect(page.getByRole("status").filter({ hasText: `${code} is QC reviewed.` })).toBeVisible(slow);
}

async function release(page: Page, owner: Page, opts: Settings, code: string) {
  const { origin, paula, steph } = opts;
  await page.goto(`${origin}${admin}/release`);
  const row = page.getByRole("table", { name: "Orders with an accepted results file" }).getByRole("row")
    .filter({ hasText: orderTitle }).filter({ hasText: code });
  const v1 = row.getByRole("link", { name: /^v1 / });
  await expect(row).toBeVisible(slow);
  if (await v1.count()) await v1.click();
  else {
    await row.getByRole("button", { name: "Build dataset v1" }).click();
    await expect(page).toHaveURL(/\/release\/[0-9a-f-]{36}\?built=1$/, slow);
  }
  await expect(page.getByRole("heading", { name: `Release · ${code} · dataset v1`, level: 1 })).toBeVisible(slow);

  async function sign(actorPage: Page, persona: Persona, role: "prepared" | "approved") {
    const signatures = actorPage.getByRole("list", { name: "Signatures" });
    const signed = signatures.getByRole("listitem", { name: `${persona.name}, signed`, exact: true });
    if (await signed.count()) return;
    const action = signatures.getByRole("listitem", { name: `${persona.name}, signature required`, exact: true })
      .or(signatures.getByRole("listitem", { name: `${persona.name}, countersign required`, exact: true }));
    await action.getByText("Role and note", { exact: true }).click();
    await action.getByRole("combobox", { name: "Role", exact: true }).selectOption(role);
    await action.getByRole("textbox", { name: "Note (optional)" }).fill("Synthetic staging follow-up plasma dataset.");
    await action.getByRole("button", { name: "Sign", exact: true }).click();
    await expect(signed).toBeVisible(slow);
  }

  const datasetUrl = new URL(new URL(page.url()).pathname, origin).href;
  const signatures = page.getByRole("list", { name: "Signatures" });
  const released = page.locator("#release-actions").getByRole("link", { name: "Open in Nexo" });
  if (!(await released.isVisible())) {
    await expect(page.getByRole("region", { name: "Signatures" })).toContainText(/\d of 2/);
    await sign(page, paula, "prepared");
    await signIn(owner, origin, steph);
    await owner.goto(datasetUrl);
    await expect(owner.getByRole("heading", { name: `Release · ${code} · dataset v1`, level: 1 })).toBeVisible(slow);
    await sign(owner, steph, "approved");
    await owner.getByRole("button", { name: "Release dataset", exact: true }).click();
    await expect(owner.getByRole("status").filter({ hasText: `${code} is now Released` })).toBeVisible(slow);
    await page.goto(datasetUrl);
  }
  await expect(released).toBeVisible(slow);
  for (const persona of [paula, steph]) {
    await expect(signatures.getByRole("listitem", { name: `${persona.name}, signed`, exact: true })).toBeVisible();
  }
  await page.goto(`${origin}${admin}/orders/${code}`);
  await expect(page.getByRole("heading", { name: "Release complete", level: 2 })).toBeVisible(slow);
  const history = page.locator(".history li small").filter({ hasNotText: /\(simulated\)|^(?:Lab|Lab staff|System)$/ });
  const assigned = page.locator(".fact-row").filter({ has: page.getByText("Assigned to", { exact: true }) })
    .locator("dd").filter({ hasNotText: /\(simulated\)|^(?:—|Unassigned)$/ });
  await shot(page, opts.evidence, "03-released-order", { mask: [history, assigned] });
}

async function publishStudy(page: Page, { origin, evidence }: Settings, code: string) {
  await page.goto(`${origin}${admin}/studies/${studyCode}`);
  const table = page.getByRole("table", { name: "Coverage", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(8, slow);
  await expect(table.getByRole("columnheader")).toHaveText(["Patient", ...followupDays.map(day => `D${day}`)]);
  await expect(table.getByRole("rowheader").getByRole("link")).toHaveText(followupPatients);
  const gaps = table.locator('[aria-label="No visit"]');
  await expect(gaps).toHaveCount(2);
  for (const [patient, day] of [["SYN-903", 3], ["SYN-907", 7]] as const) {
    const row = table.getByRole("row").filter({ has: page.getByRole("link", { name: patient, exact: true }) });
    await expect(row.getByRole("cell").nth(followupDays.indexOf(day)).locator('[aria-label="No visit"]')).toHaveCount(1);
  }
  await expect(table.getByRole("img", { name: /^goes to the Atlas as/ })).toHaveCount(30);
  await expect(table.getByText("Plasma", { exact: true })).toHaveCount(30);
  await shot(page, evidence, "01-study-matrix");
  await shot(page, evidence, "01b-study-matrix-later-days", {
    focus: () => page.getByRole("region", { name: "Coverage (scrolls)" }).evaluate(element => { element.scrollLeft = element.scrollWidth; }),
  });

  await table.getByRole("link", { name: "SYN-901", exact: true }).click();
  await expect(page.getByRole("heading", { name: "SYN-901", level: 1 })).toBeVisible(slow);
  await expect(page.getByRole("heading", { name: "Tubes", exact: true })).toBeVisible(slow);
  await shot(page, evidence, "02-patient-SYN-901");
  await page.goto(`${origin}${admin}/studies/${studyCode}`);

  const panel = page.getByRole("region", { name: "Study dataset", exact: true });
  await expect(panel).toBeVisible(slow);
  const row = panel.getByTestId("study-dataset-v1");
  if (!(await row.count())) {
    await panel.getByRole("button", { name: "Publish version 1" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Study dataset v1 published." })).toBeVisible(slow);
  }
  await expect(row.getByRole("cell", { name: `${code} v1`, exact: true })).toBeVisible(slow);
  await expect(row.getByRole("cell", { name: "30", exact: true })).toBeVisible();
  await expect(panel.locator("[data-testid^=study-dataset-v]")).toHaveCount(1);
  const open = row.getByRole("link", { name: "Open in Nexo", exact: true });
  const url = new URL((await open.getAttribute("href"))!, origin);
  expect(url.origin).toBe(origin);
  expect(url.pathname.replace(/\/$/, "")).toBe(nexo);
  expect(url.searchParams.get("dataset")).toMatch(/^[0-9a-f-]{36}$/);
  await shot(page, evidence, "04-study-dataset-v1", {
    viewport: true,
    focus: () => panel.evaluate(element => element.scrollIntoView({ block: "start" })),
  });
  return url;
}

const charts = ["Follow-up volcano", "Follow-up heatmap", "Patient trajectories", "Paired change"] as const;
const chartCard = (page: Page, label: typeof charts[number]) => page.locator(`#world .card[aria-label="${label}"]`);
const fit = (page: Page) => page.locator(".zoom-pill").getByRole("button", { name: "Fit", exact: true }).click();

async function existingCheckpoint(page: Page, origin: string) {
  await page.goto(`${origin}${nexo}/?collab=0`);
  await expect(page.locator(".start-sheet h1")).toBeVisible(slow);
  await expect(page.locator(".start-status")).toHaveCount(0, slow);
  const link = page.getByRole("link", { name: `Open ${checkpointName}`, exact: true });
  const count = await link.count();
  expect(count, "Expected a single named staging checkpoint").toBeLessThanOrEqual(1);
  return count ? new URL((await link.getAttribute("href"))!, page.url()).searchParams.get("checkpoint") : null;
}

async function verifyCharts(board: Page) {
  await fit(board);
  const plots = charts.map(name => chartCard(board, name).locator(".js-plotly-plot"));
  for (const plot of plots) await expect(plot.locator(".main-svg").first()).toBeVisible(slow);
  const [volcano, heatmap, trajectories, paired] = plots;
  await expect(volcano.locator(".scatterlayer .point")).toHaveCount(72, slow);
  const probabilities = await volcano.evaluate(element => {
    const plot = element as HTMLElement & { data?: { customdata?: [string, string, string, string, number][] }[] };
    return plot.data?.[0]?.customdata?.map(([, , p, q]) => [Number(p), Number(q)]) ?? [];
  });
  expect(probabilities.length).toBeGreaterThanOrEqual(60);
  expect(probabilities.every(pair => pair.every(value => Number.isFinite(value) && value >= 0 && value <= 1))).toBe(true);
  await expect(volcano).toContainText(/log10\(q\)/);
  await expect(heatmap.locator(".heatmaplayer image").first()).toBeVisible();
  await expect(heatmap).toContainText(/LPC/);
  await expect(trajectories.locator(".scatterlayer .js-line").first()).toBeVisible();
  await expect(paired.locator(".scatterlayer .point").first()).toBeVisible();
  await expect(paired).toContainText(/p = [\d.e-]+ · q = [\d.e-]+ · 7 pairs/);
  await expect(board.locator("#world")).not.toContainText(/No paired results|No values for this feature|No complete pairs|Statistics are off/);
}

async function setLens(board: Page) {
  const day = board.getByRole("combobox", { name: "Day", exact: true });
  const patient = board.getByRole("combobox", { name: "Patient", exact: true });
  await day.selectOption("D7");
  await patient.selectOption("SYN-901");
  await expect(day).toHaveValue("D7");
  await expect(patient).toHaveValue("SYN-901");
}

async function prepareCheckpoint(board: Page, dataset: URL, { origin, evidence }: Settings) {
  const existing = await existingCheckpoint(board, origin);
  // The individual analysis mode exposes named checkpoints in Paula's checkpoint library.
  dataset.searchParams.set("collab", "0");
  await board.goto(dataset.href);
  const follow = board.getByRole("group", { name: "Follow-up", exact: true });
  await expect(follow.getByText("8 patients × 4 time points · 2 missing visits", { exact: true })).toBeVisible(slow);
  for (const day of followupDays) await expect(follow.getByRole("spinbutton", { name: new RegExp(`D${day}$`) })).toHaveValue(String(day));
  await follow.getByRole("button", { name: "Confirm follow-up" }).click();
  await board.getByLabel("Experimental unit").selectOption("Human");
  await expect(board.getByLabel("Sample relationship")).toHaveValue("paired");
  await shot(board, evidence, "05-nexo-prepare-follow-up", {
    viewport: true,
    focus: () => follow.evaluate(element => element.scrollIntoView({ block: "start" })),
  });

  if (existing) {
    dataset.searchParams.set("checkpoint", existing);
    await board.goto(dataset.href);
  } else {
    await board.getByRole("button", { name: "Prepare and check" }).click();
    await board.getByRole("button", { name: /Open the Canvas/i }).first().click({ timeout: 90_000 });
    await expect(board.locator("#world .card")).toHaveCount(3, slow);
    await board.getByRole("button", { name: "Add canvas tab" }).click();
    const activeTab = board.getByRole("tab", { selected: true });
    await activeTab.press("F2");
    await board.getByRole("textbox", { name: "Tab name" }).fill("Follow-up");
    await board.getByRole("textbox", { name: "Tab name" }).press("Enter");

    const library = board.locator("aside.library-panel");
    if (!(await library.isVisible())) await board.getByRole("button", { name: "+ Add plot", exact: true }).click();
    await library.getByRole("group", { name: "Plot families" }).getByRole("button", { name: "Follow-up", exact: true }).click();
    // Use the same drag payload and canvas drop as the library tiles. A two-by-two layout
    // keeps every card large enough to draw live on desktop and readable in the phone overview.
    const positions = [[36, 36], [506, 36], [36, 422], [506, 422]];
    for (const [i, label] of charts.entries()) {
      const add = library.getByRole("button", { name: `Add ${label}`, exact: true });
      await expect(add).toBeEnabled(slow);
      const tile = add.locator("xpath=ancestor::article");
      const transfer = await board.evaluateHandle(() => new DataTransfer());
      const [x, y] = positions[i];
      await fit(board);
      const point = await board.locator("#viewport").evaluate((viewport, { x, y }) => {
        const rect = viewport.getBoundingClientRect();
        const camera = new DOMMatrix(getComputedStyle(viewport.querySelector("#world")!).transform);
        return { clientX: rect.left + camera.e + x * camera.a, clientY: rect.top + camera.f + y * camera.d };
      }, { x, y });
      await tile.dispatchEvent("dragstart", { dataTransfer: transfer });
      await board.locator("#viewport").dispatchEvent("drop", { ...point, dataTransfer: transfer });
      await transfer.dispose();
      const card = chartCard(board, label);
      await expect(card).toHaveCount(1, slow);
      await expect.poll(() => card.evaluate((element, point) => {
        const node = element as HTMLElement;
        return Math.hypot(node.offsetLeft - point.x, node.offsetTop - point.y);
      }, { x, y })).toBeLessThan(5);
    }
    await library.getByRole("button", { name: "Close library" }).click();
    const closeInspector = board.getByRole("button", { name: "Close inspector", exact: true });
    if (await closeInspector.isVisible()) await closeInspector.click();

    await setLens(board);
    await verifyCharts(board);
    await shot(board, evidence, "06-nexo-four-cards", { viewport: true, focus: () => fit(board) });

    await board.getByTitle("Open or save a checkpoint").click();
    const dialog = board.getByRole("dialog", { name: "Checkpoints" });
    await dialog.getByLabel("New checkpoint name").fill(checkpointName);
    await dialog.getByRole("button", { name: "Save current analysis" }).click();
    await expect(board.getByRole("button", { name: checkpointName, exact: true })).toBeVisible(slow);
    const saved = new URL(board.url()).searchParams.get("checkpoint");
    expect(saved).toBeTruthy();
    dataset.searchParams.set("checkpoint", saved!);
    await board.goto(dataset.href);
  }
  await expect(board.getByRole("button", { name: checkpointName, exact: true })).toBeVisible(slow);
  const tab = board.getByRole("tab", { name: /^Follow-up/ });
  if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  if (existing) await setLens(board);
  await verifyCharts(board);
  if (existing) await shot(board, evidence, "06-nexo-four-cards", { viewport: true, focus: () => fit(board) });
  await shot(board, evidence, "07-nexo-saved-checkpoint", { viewport: true, focus: () => fit(board) });

  // The canvas header hides the checkpoint title on phones. Capture its named library entry as well.
  await board.getByTitle("Open or save a checkpoint").click();
  const dialog = board.getByRole("dialog", { name: "Checkpoints" });
  const rows = dialog.locator("article.library-row");
  const current = rows.filter({ hasText: checkpointName });
  await expect(current).toHaveAttribute("aria-current", "true", slow);
  await shot(board, evidence, "07b-nexo-checkpoint-library", {
    viewport: true,
    focus: () => current.scrollIntoViewIfNeeded(),
    style: `
      dialog .library-row:not([aria-current="true"]) { display: none !important; }
      dialog .library-row[aria-current="true"] strong { white-space: normal; overflow-wrap: anywhere; }
    `,
  });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  console.log(`Published ${studyCode} v1. Nexo staging checkpoint: ${dataset.pathname}${dataset.search}`);
}

test("seed, release and verify the synthetic follow-up in staging", async ({ browser, page }) => {
  const opts = settings();
  const { origin, paula } = opts;
  await stagingOnly(page.context(), origin);
  await signIn(page, origin, paula);
  const clientPath = await test.step("Find the synthetic client and enable Nexo", () => ensureClient(page, origin));
  const code = await test.step("Find the synthetic order or place it in STD001", () => ensureOrder(page, origin, clientPath));
  console.log(`Synthetic follow-up order: ${code}`);
  await test.step("Receive the 30 dated tubes", () => receiveTubes(page, origin, code));
  const plasma = await test.step("Register plasma and live neutrophils", () => registerSamples(page, origin, code));
  await test.step("Batch only the plasma samples and accept the synthetic SCIEX export", () => batchAndIngest(page, origin, code, plasma));
  await test.step("Record QC review", () => reviewQc(page, origin, code));
  const ownerContext = await browser.newContext({ viewport: desktop });
  try {
    await stagingOnly(ownerContext, origin);
    const owner = await ownerContext.newPage();
    await test.step("Build and release order dataset v1 with two demo signers", () => release(page, owner, opts, code));
  } finally {
    await ownerContext.close();
  }
  const dataset = await test.step("Verify the visits and Atlas dots, then publish study dataset v1", () => publishStudy(page, opts, code));
  await test.step("Prepare in Nexo, verify the four cards and reopen the named checkpoint", () => prepareCheckpoint(page, dataset, opts));
});
