#!/usr/bin/env node
// Records the patient follow-up journey for the manual, the way the golden journey does (docs/admin/admin-golden-journey.md):
// <evidence>/desktop/<nn>-<slug>.png at 1440×900, <evidence>/mobile/<nn>-<slug>.png at 390×844 (the same page resized), and
// <evidence>/steps.json [{ n, slug, title, actor, area, url_path }]. Then run tools/build-screenshots.mjs on <evidence>.
// Synthetic data only: Admin's example workspace (Example Cedar, SYN-001..004, STD001) and Nexo's mock follow-up dataset
// (P01..P08, ORD058 v1 and v2). Both must already be running, from the repository root:
//   (cd frontends/admin && ADMIN_MOCK=1 NEXT_PUBLIC_NEXO_URL=http://localhost:3120/nexo/ npm run dev)    → :3000/admin
//   (cd frontends/nexo && sh scripts/vendor-plotly.sh && VITE_API_MOCK=1 npx vite --port 3120)         → :3120/nexo/
// Usage: node tools/capture-followup.mjs /path/to/evidence /path/to/node_modules   (any node_modules with Playwright)
// HELP_ADMIN_URL and HELP_NEXO_URL override the two addresses.
import { createRequire } from 'node:module';
import { mkdir, rm, writeFile } from 'node:fs/promises';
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
try {
  // ---------------------------------------------------------------- Admin, example workspace
  const page = await browser.newPage({ viewport: DESKTOP });
  await hideDevTools(page);
  await page.goto(`${admin}/sign-in`);
  await page.getByRole('button', { name: /Enter example workspace/i }).click();
  await page.waitForURL(/\/(pipeline|choose-client)/);

  await page.goto(`${admin}/receive?client=example-cedar`);
  await page.getByLabel('Arrived with order').selectOption('ORD057');
  await page.getByLabel('Label text').fill('SYN-001');
  await page.getByRole('button', { name: 'Use this ID' }).click();
  await page.getByRole('button', { name: /^Use suggested: 21$/ }).waitFor();
  await shot(page, 'receive-tube', lab('Receive a tube: the label read, the suggested day offered'));

  await page.getByRole('button', { name: /^Use suggested: 21$/ }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByText('Last recorded: SYN-001 · day 21').waitFor();
  await page.getByLabel('Label text').fill('SYN-003');
  await page.getByRole('button', { name: 'Use this ID' }).click();
  await page.getByRole('checkbox', { name: /Day pending/ }).check();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByText('Last recorded: SYN-003 · day pending').waitFor();
  await shot(page, 'receive-tube-recorded', lab('Receive a tube: a second tube recorded with Day pending'));

  await page.goto(`${admin}/clients/example-cedar`);
  await page.locator('#clinical-source').waitFor();
  await shot(page, 'clinical-source', lab('Client page: Clinical metadata source'), { clip: around('section[aria-labelledby="clinical-source"]') });

  await page.goto(`${admin}/clients/example-cedar/clinical`);
  await shot(page, 'clinical-workbook', lab('Clinical workbook: sync status and manual upload'));

  await page.goto(`${admin}/patients/SYN-001?client=example-cedar`);
  await page.getByRole('heading', { name: 'Tubes by day' }).waitFor();
  await shot(page, 'patient-page', lab('Patient SYN-001: clinical data and tubes by day'));

  await page.goto(`${admin}/studies/STD001`);
  await page.getByRole('table', { name: 'Coverage' }).waitFor();
  await shot(page, 'study-coverage', lab('Study STD001: patients and days, and the study dataset'));

  await page.getByRole('button', { name: 'Publish version 2' }).click();
  await page.getByText('Study dataset v2 published.', { exact: false }).waitFor({ timeout: 60_000 });
  await shot(page, 'study-dataset-published', lab('Study STD001: version 2 published'), { clip: around('section[aria-labelledby="study-dataset-title"]') });
  await page.close();

  // ---------------------------------------------------------------- Nexo mock, follow-up dataset ORD058
  const board = await browser.newPage({ viewport: DESKTOP });
  await board.goto(`${nexo}?dataset=${followUpV1}`);
  const followUp = board.getByRole('group', { name: 'Follow-up' });
  await followUp.waitFor();
  await shot(board, 'nexo-followup-prepare', analysis('Prepare: the follow-up block and the suggested paired design'), {
    focus: async p => { await p.getByRole('group', { name: 'Follow-up' }).evaluate(el => el.scrollIntoView({ block: 'start' })); await p.waitForTimeout(300); },
  });

  await followUp.getByRole('button', { name: 'Confirm follow-up' }).click();
  await board.locator('select').filter({ hasText: 'Choose a unit' }).selectOption('Human');
  await board.getByRole('button', { name: 'Prepare and check' }).click();
  await board.getByRole('button', { name: /Open the Canvas/i }).first().click();
  await board.waitForFunction(() => window.__nexo?.store?.get()?.nodes?.length >= 3, null, { timeout: 60_000 });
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
} finally {
  await browser.close();
}
console.log(`Recorded ${recorded.length} steps in ${evidence}. Next: node tools/build-screenshots.mjs ${evidence} <admin node_modules>`);
