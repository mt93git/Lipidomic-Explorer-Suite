#!/usr/bin/env node
// Records the patient follow-up journey for the manual, the way the golden journey does (docs/admin/admin-golden-journey.md):
// <evidence>/desktop/<nn>-<slug>.png at 1440×900, <evidence>/mobile/<nn>-<slug>.png at 390×844 (the same page resized), and
// <evidence>/steps.json [{ n, slug, title, actor, area, url_path }]. Then run tools/build-screenshots.mjs on <evidence>.
// Synthetic data only: Admin's example workspace (Example Cedar, SYN-001..004, STD001) and Nexo's mock follow-up dataset
// (P01..P08, ORD058 v1 and v2). Both must already be running, from the repository root:
//   (cd frontends/admin && ADMIN_MOCK=1 NEXT_PUBLIC_NEXO_URL=http://localhost:3120/nexo/ npm run dev)    → :3000/admin
//   (cd frontends/nexo && sh scripts/vendor-plotly.sh && VITE_API_MOCK=1 npx vite --port 3120)         → :3120/nexo/
// Usage: node tools/capture-followup.mjs /path/to/evidence /path/to/node_modules   (any node_modules with Playwright)
// HELP_ADMIN_URL and HELP_NEXO_URL override the two addresses. HELP_PARTS records only some parts, for example
// HELP_PARTS=analyses (the follow-up cards, Nexo only); design records the Canvas study design. Upload uses its own HTTP mock (see below).
import { createRequire } from 'node:module';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const [evidence, modules] = process.argv.slice(2);
if (!evidence || !modules) throw new Error('Pass the evidence directory and a node_modules directory with Playwright.');
const require = createRequire(join(resolve(modules), '..', 'package.json'));
const { chromium } = require('playwright');
const admin = (process.env.HELP_ADMIN_URL || 'http://localhost:3000/admin').replace(/\/+$/, '');
const nexo = (process.env.HELP_NEXO_URL || 'http://localhost:3120/nexo/').replace(/\/?$/, '/');
const followUpV1 = '7d2b9c4e-1a3f-4e6d-8b05-2c9f6a1e0058'; // frontends/nexo/src/mock/dataset.ts
const DESKTOP = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
const recorded = [];
const parts = new Set((process.env.HELP_PARTS || 'admin,nexo,analyses,design').split(','));

await rm(evidence, { recursive: true, force: true });
for (const folder of ['desktop', 'mobile']) await mkdir(join(evidence, folder), { recursive: true });

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}
// One step: the full page at both sizes. focus (optional) runs after each resize, for screens that scroll inside the app
// (Nexo) or that the manual shows from one panel down; clip (optional) returns the page region to keep.
async function shot(page, slug, info, { focus, clip } = {}) {
  await settle(page);
  const n = recorded.length + 1, name = `${String(n).padStart(2, '0')}-${slug}.png`;
  for (const [folder, size] of [['desktop', DESKTOP], ['mobile', PHONE]]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(500); // the layout answers the new width
    if (focus) await focus(page);
    await page.evaluate(() => document.fonts.ready);
    // A phone capture keeps the phone's own width even when a wide table makes the page scroll sideways.
    const region = clip ? await clip(page) : folder === 'mobile'
      ? { x: 0, y: 0, width: size.width, height: await page.evaluate(() => document.documentElement.scrollHeight) } : null;
    await page.screenshot({ path: join(evidence, folder, name), fullPage: true, ...(region && { clip: region }) });
  }
  await page.setViewportSize(DESKTOP);
  const url = new URL(page.url());
  recorded.push({ n, slug, ...info, url_path: url.pathname.replace(/^\/admin(?=\/)/, '') });
  await writeFile(join(evidence, 'steps.json'), `${JSON.stringify(recorded, null, 2)}\n`);
  console.log(`${name}  ${info.title}`);
}
const lab = title => ({ title, actor: 'Demo Lab Owner (example workspace)', area: 'lab' });
const analysis = title => ({ title, actor: 'Lab staff (Nexo mock)', area: 'analysis' });
// A panel and a margin around it, the full width of the page.
const around = selector => async page => {
  const box = await page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top + scrollY, height: r.height }; });
  const width = Math.min(await page.evaluate(() => document.documentElement.clientWidth), page.viewportSize().width);
  const top = Math.max(0, Math.floor(box.top - 24));
  return { x: 0, y: top, width, height: Math.ceil(box.height + 48) };
};

const browser = await chromium.launch();
// The development build's floating Next.js indicator is not part of the app.
const hideDevTools = page => page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = 'nextjs-portal { display: none !important; }';
  document.head.append(style);
}));
// Prepare ORD058 v1 with the suggested paired design and open its Canvas.
async function openFollowUpCanvas(board, { recordPrepare = false } = {}) {
  await board.goto(`${nexo}?dataset=${followUpV1}`);
  const followUp = board.getByRole('group', { name: 'Follow-up' });
  await followUp.waitFor();
  if (recordPrepare) {
    await shot(board, 'nexo-followup-prepare', analysis('Prepare: the follow-up block and the suggested paired design'), {
      focus: async p => { await p.getByRole('group', { name: 'Follow-up' }).evaluate(el => el.scrollIntoView({ block: 'start' })); await p.waitForTimeout(300); },
    });
  }
  await followUp.getByRole('button', { name: 'Confirm follow-up' }).click();
  await board.locator('select').filter({ hasText: 'Choose a unit' }).selectOption('Human');
  await board.getByRole('button', { name: 'Prepare and check' }).click();
  await board.getByRole('button', { name: /Open the Canvas/i }).first().click();
  await board.waitForFunction(() => window.__nexo?.store?.get()?.nodes?.length >= 3, null, { timeout: 60_000 });
}
try {
  // Upload uses the HTTP client because VITE_API_MOCK=1 skips straight to Prepare.
  // Start a second local Vite with VITE_API_MOCK=0 on port 3121, then run HELP_PARTS=upload.
  if (parts.has('upload')) {
    const page = await browser.newPage({ viewport: DESKTOP });
    await page.route('**/admin/api/session-token', route => route.fulfill({
      json: { accessToken: 'synthetic', expiresAt: Math.floor(Date.now() / 1000) + 3600, view: 'staff' },
    }));
    await page.route('**/api/v1/datasets', route => route.fulfill({ json: { datasets: [] } }));
    await page.route('**/api/v1/checkpoints', route => route.fulfill({ json: [] }));
    // The first response for admin-dataset-v1-synthetic.xlsx in test_api_dataset_upload.R.
    const sheets = ['Abundance', 'Metadata', 'Internal_Standards', 'QC_Injections', 'Provenance'];
    const fields = [
      ['mapGroup1', 'Condition / Group 1', 'Group1Term'], ['mapGroup2', 'Tissue / Group 2', 'Group2Term'],
      ['mapReplicate', 'Replicate', 'ReplicateTerm'], ['mapPatientNumber', 'Donor / Patient number', 'PatientTerm'],
      ['mapTimePoint', 'Time point', 'TimePointTerm'],
    ];
    const columns = fields.map(([, , column]) => column);
    const missing = [
      { name: 'sheet', label: 'Abundance worksheet', choices: [...sheets, '__all__'], detected: 'Abundance' },
      { name: 'metadataSheet', label: 'Sample labels worksheet', choices: [...sheets, '__none__'], detected: 'Metadata' },
      { name: 'idColumn', label: 'Column containing sample identifier', choices: ['FullName', ...columns], detected: 'FullName' },
      ...fields.map(([name, label, column]) => ({ name, label, choices: ['__none__', ...columns], detected: name === 'mapTimePoint' ? '__none__' : column })),
    ];
    await page.route('**/api/v1/datasets/upload', route => route.fulfill({ status: 422, json: { reason: 'upload_choices_required', missing } }));
    await page.goto(process.env.HELP_UPLOAD_URL || 'http://localhost:3121/nexo/');
    await page.getByRole('button', { name: 'Upload an Excel workbook' }).click();
    const dialog = page.getByRole('dialog', { name: 'Upload an Excel workbook' });
    await dialog.getByLabel('Excel workbook', { exact: true }).setInputFiles(
      fileURLToPath(new URL('../../../tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx', import.meta.url)));
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.getByRole('button', { name: 'Change how the workbook is read' }).waitFor();
    await shot(page, 'nexo-upload-summary', analysis('Upload: the sheets and columns read from a standard workbook'), { clip: around('.upload-dataset') });
    await page.close();
  }

  // ---------------------------------------------------------------- Admin, example workspace
  if (parts.has('admin')) {
    const page = await browser.newPage({ viewport: DESKTOP });
    await hideDevTools(page);
    await page.goto(`${admin}/sign-in`);
    await page.getByRole('button', { name: /Enter example workspace/i }).click();
    await page.waitForURL(/\/(pipeline|choose-client)/);

    await page.goto(`${admin}/receive?client=example-cedar`);
    await page.getByLabel('Arrived with order').selectOption('ORD057');
    await page.getByLabel('Label text').fill('SYN-001');
    await page.getByRole('button', { name: 'Use this ID' }).click();
    await page.getByRole('radio', { name: 'D21 suggested' }).waitFor({ state: 'attached' });
    await shot(page, 'receive-tube', lab('Receive a tube: the label read, the suggested day offered'));

    await page.getByRole('radio', { name: 'D21 suggested' }).check({ force: true });
    await page.getByRole('button', { name: 'Confirm SYN-001 · D21', exact: true }).click();
    await page.getByRole('region', { name: 'Recorded tube SYN-001 · D21' }).waitFor();
    await page.getByRole('button', { name: 'Receive the next tube' }).click();
    await page.getByLabel('Label text').fill('SYN-003');
    await page.getByRole('button', { name: 'Use this ID' }).click();
    await page.getByRole('checkbox', { name: /Day pending/ }).check();
    await page.getByRole('button', { name: 'Confirm SYN-003 · day pending', exact: true }).click();
    await page.getByRole('region', { name: 'Recorded tube SYN-003 · Day pending' }).waitFor();
    await shot(page, 'receive-tube-recorded', lab('Receive a tube: a second tube recorded with Day pending'));

    await page.goto(`${admin}/clients/example-cedar?tab=clinical`);
    await page.locator('#clinical-source').waitFor();
    await shot(page, 'clinical-source', lab('Client page: Clinical metadata source'), { clip: around('section[aria-labelledby="clinical-source"]') });

    await page.goto(`${admin}/clients/example-cedar/clinical`);
    await shot(page, 'clinical-workbook', lab('Clinical workbook: sync status and manual upload'));

    await page.goto(`${admin}/patients/SYN-001?client=example-cedar`);
    await page.getByRole('heading', { name: 'Tubes', exact: true }).waitFor();
    await shot(page, 'patient-page', lab('Patient SYN-001: clinical data and tubes by day'));

    await page.goto(`${admin}/studies/STD001`);
    await page.getByRole('table', { name: 'Coverage' }).waitFor();
    await shot(page, 'study-coverage', lab('Study STD001: patients and days, and the study dataset'));

    await page.getByRole('button', { name: 'Publish version 2' }).click();
    await page.getByText('Study dataset v2 published.', { exact: false }).waitFor({ timeout: 60_000 });
    await shot(page, 'study-dataset-published', lab('Study STD001: version 2 published'), { clip: around('section[aria-labelledby="study-dataset-title"]') });
    await page.close();
  }

  // ---------------------------------------------------------------- Nexo mock, follow-up dataset ORD058
  if (parts.has('nexo')) {
    const board = await browser.newPage({ viewport: DESKTOP });
    await openFollowUpCanvas(board, { recordPrepare: true });
    await board.getByRole('combobox', { name: 'Patient' }).selectOption('P01');
    await board.evaluate(() => { window.__nexo.autosave.markDirty(); return window.__nexo.autosave.flush(); });
    await board.waitForURL(/checkpoint=/);
    // Reopen the saved board: the mock also serves ORD058 v2, with a Day 42 visit for P01 and P02.
    await board.reload();
    const confirm = board.getByRole('button', { name: 'Confirm study design' });
    await confirm.waitFor({ timeout: 30_000 }).then(() => confirm.click()).catch(() => undefined);
    await board.getByRole('button', { name: 'Redraw plots with version 2' }).waitFor({ timeout: 30_000 });
    await board.getByRole('button', { name: 'Fewer tips' }).click().catch(() => undefined);
    await board.waitForTimeout(1500);
    await shot(board, 'nexo-followup-canvas', analysis('Canvas: the new-visits notice and the Day and Patient controls'));
    await board.close();
  }

  if (parts.has('design')) {
    const board = await browser.newPage({ viewport: DESKTOP });
    await openFollowUpCanvas(board);
    const settings = board.getByRole('button', { name: 'Analysis settings', exact: true });
    const openSettings = async () => {
      if (!(await settings.isVisible())) await board.getByRole('button', { name: 'Canvas tools' }).click();
      await settings.click();
    };
    await openSettings();
    const sheet = board.getByRole('dialog', { name: 'Analysis settings' });
    await sheet.getByText('Paired (same patient over time) · Human').waitFor();
    await shot(board, 'nexo-study-design-settings', analysis('Analysis settings: the current paired design'));
    await sheet.getByRole('button', { name: 'Study design…' }).click();
    const dialog = board.getByRole('dialog', { name: 'Confirm study design' });
    await dialog.getByLabel('Sample relationship').selectOption('independent');
    await shot(board, 'nexo-study-design-dialog', analysis('Study design: choosing independent units'), { clip: around('dialog[open]') });
    await dialog.getByRole('button', { name: 'Confirm study design' }).click();
    await openSettings();
    await sheet.getByText('Independent experimental units · Human').waitFor();
    await sheet.getByRole('button', { name: 'Study design…' }).click();
    await dialog.getByLabel('Sample relationship').selectOption({ label: 'Paired (same patient over time)' });
    await dialog.getByRole('button', { name: 'Confirm study design' }).click();
    await board.getByRole('combobox', { name: 'Day' }).waitFor();
    await board.close();
  }

  // ---------------------------------------------------------------- Nexo mock, the four follow-up cards
  if (parts.has('analyses')) {
    const board = await browser.newPage({ viewport: DESKTOP });
    await openFollowUpCanvas(board);
    await board.getByRole('button', { name: 'Fewer tips' }).click().catch(() => undefined);
    // A clean canvas for the four cards: the opening plots go, as their card menus would remove them.
    await board.evaluate(() => { for (const node of window.__nexo.store.get().nodes) window.__nexo.handle.remove(node.id); });
    const dismissRemoved = () => board.locator('.toast').filter({ hasText: /Cards? removed/ }).getByRole('button', { name: 'Dismiss' }).click();
    await dismissRemoved();
    const library = board.locator('aside.library-panel');
    if (!(await library.isVisible())) await board.getByRole('button', { name: '+ Add plot' }).click();
    await library.getByRole('group', { name: 'Plot families' }).getByRole('button', { name: 'Follow-up', exact: true }).click();
    await board.mouse.move(0, 0); // no tile under the pointer
    await board.waitForTimeout(500);
    await shot(board, 'nexo-followup-library', analysis('Plot library: the Follow-up group and its four cards'), { clip: around('aside.library-panel') });

    // Two by two, in reading order: the two summaries of all patients, then the two per-patient cards.
    const grid = { 'Follow-up volcano': [40, 40], 'Follow-up heatmap': [520, 40], 'Patient trajectories': [40, 440], 'Paired change': [520, 440] };
    for (const name of Object.keys(grid)) {
      await library.getByRole('button', { name: `Add ${name}`, exact: true }).click();
      await board.waitForFunction(label => window.__nexo.store.get().nodes.some(node => node.label === label), name);
    }
    await board.evaluate(grid => {
      for (const node of window.__nexo.store.get().nodes) window.__nexo.handle.setCardPosition(node.id, { x: grid[node.label][0], y: grid[node.label][1] });
    }, grid);
    await library.getByRole('button', { name: 'Close library' }).click();
    const fit = async p => { await p.getByRole('button', { name: 'Fit', exact: true }).click(); await p.waitForTimeout(800); };
    const select = async (p, label) => {
      await p.evaluate(label => window.__nexo.handle.focusNode(window.__nexo.store.get().nodes.find(node => node.label === label).id), label);
      await p.getByRole('heading', { name: label }).waitFor().catch(() => undefined);
    };
    await select(board, 'Follow-up heatmap');
    await board.getByRole('combobox', { name: 'Level' }).selectOption('category');
    await select(board, 'Follow-up volcano');
    await board.getByRole('combobox', { name: 'Significance axis' }).waitFor();
    await board.waitForTimeout(1500);
    await shot(board, 'nexo-followup-cards', analysis('Canvas: the four follow-up cards, with the volcano’s settings'), { focus: fit });

    await board.getByRole('combobox', { name: 'Day' }).selectOption('D7');
    await board.getByRole('combobox', { name: 'Patient' }).selectOption('P01');
    await select(board, 'Patient trajectories');
    const level = board.getByRole('combobox', { name: 'Level' });
    await level.selectOption('category');
    const feature = board.getByRole('combobox', { name: 'Feature' });
    await feature.fill('GP');
    await feature.press('Tab');
    await board.getByRole('button', { name: 'Change from baseline' }).click();
    await board.waitForTimeout(2000);
    // The last picture keeps the two per-patient cards: under a Day or Patient lens the two summaries only add a note that
    // the lens does not apply to them.
    await board.evaluate(() => {
      const { handle, store } = window.__nexo;
      for (const node of store.get().nodes) if (/^Follow-up (volcano|heatmap)$/.test(node.label)) handle.remove(node.id);
      for (const node of store.get().nodes) handle.setCardPosition(node.id, { x: node.x, y: 40 });
    });
    await dismissRemoved();
    await select(board, 'Patient trajectories');
    await board.waitForTimeout(1500);
    await shot(board, 'nexo-followup-patient', analysis('Canvas: Day D7 and patient P01, GP trajectories as change from baseline'), { focus: fit });
    await board.close();
  }
} finally {
  await browser.close();
}
console.log(`Recorded ${recorded.length} steps in ${evidence}. Next: node tools/build-screenshots.mjs ${evidence} <admin node_modules>`);
