// Nexo for behaviour datasets, phase P5b (docs/integration/nexo-behaviour/CONTEXT.md), against the mock API: the mock's
// released behaviour dataset (synthetic STD900, src/mock/behaviour.ts, the fixture's numbers) opens on its read-only
// Prepare screen, then its quality check (cells per sample, minutes by condition, the positions note), then the canvas,
// whose shell has no Targeted lipids, analysis settings, session palette or Diagnostics and whose band reads cells,
// samples and subjects; the Library offers the six behaviour groups and no lipid group; one card of each level is added
// and draws; the Inspector's Data tab changes a card, its Stats tab shows the API's median and range (no test); the Day
// and Patient lenses redraw the cards that follow them; the board is saved and reopened from its checkpoint.
// node tests/dual-ui/test_nexo_behaviour.cjs      (NEXO_BROWSERS=chromium limits the run; NEXO_PLOTLY_JS for the build)
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const nexo = path.join(root, 'frontends/nexo');
const ci = path.join(root, 'tests/browser/ci');
const DATASET = '6b1e9d3a-2c4f-4e8a-9d17-3a5b7c9e0900';
let server;
function run(command, args, env = {}) {
  const result = spawnSync(command, args, { cwd: nexo, env: { ...process.env, ...env }, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
}
function port() {
  return new Promise((resolve, reject) => {
    const s = net.createServer(); s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
// The Plotly title each card draws now (its figure's layout.title), by card label.
// (presentedPlot: the figure the card holds, live or frozen, with the lens applied).
const titles = page => page.evaluate(() => Object.fromEntries(window.__nexo.handle.getSession().canvas.nodes.map(n =>
  [n.id, window.__nexo.handle.presentedPlot(n.id)?.figure?.layout?.title?.text ?? null])));
const titleOf = (page, id) => page.evaluate(id => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text ?? '', id);
const layoutOf = (page, id) => page.evaluate(id => JSON.stringify(window.__nexo.handle.presentedPlot(id)?.figure?.layout ?? {}), id);
const nodes = page => page.evaluate(() => window.__nexo.handle.getSession().canvas.nodes.map(n => ({ id: n.id, source: n.instance?.source, inputs: n.instance?.inputs ?? {}, height: n.height })));
// Every card in view (off-screen cards stay culled by the live tiers), then each one's figure drawn.
async function drawn(page, count) {
  await page.waitForFunction(n => window.__nexo?.handle?.getSession().canvas.nodes.length >= n, count, { timeout: 30000 });
  const close = page.getByRole('button', { name: 'Close library', exact: true }); if (await close.isVisible()) await close.click();
  await page.evaluate(() => window.__nexo.handle.fit());
  await page.waitForFunction(n => window.__nexo.handle.getSession().canvas.nodes.filter(node => window.__nexo.handle.presentedPlot(node.id)?.figure?.layout?.title?.text).length >= n, count, { timeout: 30000 });
}

async function browserTests(pw, name, base) {
  const browser = await pw[name].launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } }), errors = [];
    context.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    context.on('weberror', e => errors.push(e.error().message));
    // The mock's behaviour dataset is listed on Start; the companion's tips (another suite's subject) stay out of the clicks.
    await context.addInitScript(() => {
      try { sessionStorage.setItem('nexo-mock-behaviour', '1'); } catch {}
      document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = '.companion-pop{display:none!important}'; document.head.append(style); });
    });
    const page = await context.newPage();

    // 0. Start lists the behaviour dataset beside the lipid ones (mock flag), and a lipid row is unchanged.
    await page.goto(`${base}/nexo/`); await page.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor();
    await page.getByText('STD900', { exact: false }).first().waitFor();
    console.log(`PASS behaviour ${name} start-lists-dataset`);

    // 1. The Admin's link opens the read-only behaviour Prepare: groups, days and undated draws, conditions, the rules.
    await page.goto(`${base}/nexo/?dataset=${DATASET}`);
    const prep = page.locator('.behaviour-entry');
    await prep.getByRole('heading', { name: 'Prepare STD900 · v1', level: 1 }).waitFor();
    const groups = await prep.getByRole('group', { name: 'Groups' }).locator('.behaviour-list b').allTextContents();
    assert.deepEqual(groups, ['Healthy donor', 'Hospitalized control', 'Severe sepsis', 'Septic shock']);
    assert.match(await prep.getByRole('group', { name: 'Groups' }).textContent(), /Diagnosis pending: draws of 2 patients/);
    assert.deepEqual(await prep.getByRole('group', { name: 'Visits' }).locator('.behaviour-list b').allTextContents(), ['D0', 'D2', 'D5']);
    assert.match(await prep.getByRole('group', { name: 'Visits' }).textContent(), /\d+ undated draws?/);
    assert.deepEqual(await prep.locator('.behaviour-chips li').allTextContents(), ['Control', 'LTB4+fMLP', 'TL0259']);
    const rules = await prep.locator('.behaviour-rules').textContent();
    assert.match(rules, /counts once/); assert.match(rules, /Median and range only/); assert.match(rules, /fewer than 30 cells/);
    assert.equal(await prep.locator('input, select, textarea').count(), 0, 'Prepare has no setting to change');
    assert.match(await prep.locator('.facts').textContent(), /Minimum cells30/);
    assert.equal(await page.locator('.entry-page nav').getByText('Diagnostics').count(), 0, 'no Diagnostics step');
    console.log(`PASS behaviour ${name} prepare-read-only`);

    // 2. The quality check: two charts from /quality, the positions note, Open the Canvas.
    await page.getByRole('button', { name: 'Go to the quality check' }).click();
    const check = page.locator('.behaviour-check');
    await check.getByRole('heading', { name: 'Quality check', level: 1 }).waitFor();
    await check.locator('.behaviour-plot .main-svg').nth(1).waitFor();
    assert.equal(await check.locator('.check-cards section').count(), 3);
    assert.match(await check.getByRole('heading', { name: 'Cells per sample' }).locator('..').textContent(), /low samples? \(fewer than 30 cells\): marked and kept/);
    assert.equal((await check.locator('.behaviour-positions').textContent()).trim(), 'Not available: positions are pooled in the dataset.');
    // Back returns to Prepare and forward again.
    await page.locator('.check-bar').getByRole('button', { name: 'Back to Prepare' }).click();
    await prep.getByRole('heading', { name: 'Prepare STD900 · v1' }).waitFor();
    await page.getByRole('button', { name: 'Go to the quality check' }).click();
    await page.getByRole('button', { name: 'Open the Canvas' }).click();
    await page.locator('#canvas-host').waitFor();
    console.log(`PASS behaviour ${name} quality-check`);

    // 3. The shell: the band reads cells, samples and subjects; no lipid control; Day and Patient lenses.
    const band = page.locator('.status-band');
    assert.match(await band.locator('.dataset-summary').textContent(), /^[\d,]+ cells · \d+ samples · \d+ subjects$/);
    assert.equal(await page.locator('[data-cohort-trigger]').count(), 0, 'no Targeted lipids');
    assert.equal(await page.locator('[data-analysis-trigger]').count(), 0, 'no analysis settings');
    assert.equal(await page.getByRole('button', { name: 'Diagnostics' }).count(), 0, 'no Diagnostics');
    assert.equal(await page.locator('.rail button[aria-label="Session palette"], .rail button[aria-label="Palettes"]').count(), 0, 'no session palette');
    assert.deepEqual(await page.getByLabel('Day', { exact: true }).locator('option').allTextContents(), ['All days', 'D0', 'D2', 'D5']);
    assert.ok((await page.getByLabel('Patient', { exact: true }).locator('option').count()) > 5);
    console.log(`PASS behaviour ${name} shell`);

    // 4. The Library: the six behaviour groups, no lipid group.
    const library = page.locator('.library-results');
    await library.locator('.library-group summary').first().waitFor();
    const labels = await library.locator('.library-group > summary').evaluateAll(list => list.map(s => s.firstChild.textContent));
    assert.deepEqual(labels, ['Quality check', 'Composition', 'Groups', 'Over visits', 'Transitions', 'Cell measures']);
    console.log(`PASS behaviour ${name} library-six-groups`);

    // 5. One card of each level: whole dataset, one patient at one draw, groups, one patient over visits.
    for (const label of ['Cells per sample', 'Mix by condition', 'Share by group', 'Behaviour over visits']) {
      await library.getByRole('button', { name: `Add ${label}`, exact: true }).click();
      await page.waitForTimeout(200);
    }
    await drawn(page, 4);
    let placed = await nodes(page);
    assert.deepEqual(placed.map(n => n.source).sort(), ['nexo_behaviour-cells', 'nexo_behaviour-group-dots', 'nexo_behaviour-mix-sample', 'nexo_behaviour-trajectories']);
    // Each card's body leaves its plot at least the room minCardHeight asks for under the note rows (CARD_CHROME 36 px).
    const room = await page.evaluate(() => window.__nexo.handle.getSession().canvas.nodes.map(n => { const m = window.__nexo.handle.presentedPlot(n.id).figure.layout.margin; return n.height - 36 - m.t - m.b; }));
    for (const r of room) assert.ok(r >= 139, `a card leaves its plot room (${r} px)`);
    assert.equal(await page.locator('.card .card-status[data-state=error]').count(), 0);
    const id = kind => placed.find(n => n.source === 'nexo_behaviour-' + kind).id;
    let t = await titles(page);
    assert.equal(t[id('cells')].includes('Cells per sample'), true);
    assert.match(t[id('group-dots')], /B1 by group · Control/);
    assert.match(t[id('trajectories')], /B1 over visits · Control/);
    console.log(`PASS behaviour ${name} cards-each-level`);

    // 6. Inspector: Data changes the behaviour; Stats is the API's median and range, never a test; Export has the rows.
    await page.evaluate(id => window.__nexo.handle.focusNode(id), id('group-dots'));
    await page.locator(`.card[data-id="${id('group-dots')}"]`).locator('header').click();
    const inspector = page.locator('#inspector');
    await inspector.getByRole('tab', { name: 'Data' }).waitFor();
    assert.deepEqual(await inspector.getByRole('tab').allTextContents(), ['Data', 'Style', 'Stats', 'Export']);
    await inspector.getByLabel('Behaviour', { exact: true }).selectOption('B3');
    await page.waitForFunction(id => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text?.startsWith('B3 by group'), id('group-dots'));
    assert.deepEqual(await inspector.getByLabel('Condition', { exact: true }).locator('option').allTextContents(), ['Control', 'LTB4+fMLP', 'TL0259']);
    await inspector.getByRole('tab', { name: 'Stats' }).click();
    const stats = inspector.locator('[data-section=behaviour-stats]');
    await stats.locator('table').waitFor();
    assert.deepEqual(await stats.locator('thead th').allTextContents(), ['Group', 'n', 'Median', 'Range']);
    assert.ok(await stats.locator('tbody tr').count() >= 4);
    assert.match(await stats.textContent(), /No statistical test, no p-value/);
    assert.doesNotMatch(await stats.locator('table').textContent(), /p-value|p =|t-test|Wilcoxon/i);
    await inspector.getByRole('tab', { name: 'Export' }).click();
    await inspector.getByRole('button', { name: 'Download rows (CSV)' }).waitFor();
    console.log(`PASS behaviour ${name} inspector`);

    // 7. The lenses: a Patient redraws the one-draw card for that patient, a Day picks that patient's draw; the
    // trajectories mark the patient without a new title; the group card says the Day lens is not applied.
    // The fixture's patients: one with a D2 draw, one with only an undated draw (synthetic, src/mock/behaviourFixture.json).
    const draws = require(path.join(nexo, 'src/mock/behaviourFixture.json')).summary.drawList.filter(d => d.status === 'exported');
    const withD2 = draws.find(d => d.day === 2).patient, undatedOnly = draws.find(d => draws.filter(x => x.patient === d.patient).every(x => x.day === null)).patient;
    await page.getByLabel('Patient', { exact: true }).selectOption(withD2);
    await page.waitForFunction(([id, p]) => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text?.startsWith(p), [id('mix-sample'), withD2], { timeout: 15000 });
    await page.getByLabel('Day', { exact: true }).selectOption('D2');
    await page.waitForFunction(([id, p]) => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text === p + ' · D2', [id('mix-sample'), withD2], { timeout: 15000 });
    await page.waitForFunction(id => /Day lens not applied/.test(JSON.stringify(window.__nexo.handle.presentedPlot(id)?.figure?.layout?.annotations ?? [])), id('group-dots'), { timeout: 15000 });
    await page.getByLabel('Patient', { exact: true }).selectOption(undatedOnly);
    await page.waitForFunction(([id, p]) => JSON.stringify(window.__nexo.handle.presentedPlot(id)?.figure?.layout?.annotations ?? []).includes(p + ' has no draw at D2 (Day lens not applied)'), [id('mix-sample'), undatedOnly], { timeout: 15000 });
    assert.match(await titleOf(page, id('trajectories')), /^B1 over visits/);
    assert.match(await layoutOf(page, id('cells')), /Cells per sample/);
    console.log(`PASS behaviour ${name} lenses`);

    // 8. Save (autosave's flush, as the toolbar's save does) and reopen from the checkpoint: the same cards, drawn, the
    // B3 choice kept, kept in Nexo's checkpoint member (followUpCard) and never sent to Team.
    await page.evaluate(() => window.__nexo.autosave.flush());
    await page.waitForFunction(() => new URL(location.href).searchParams.has('checkpoint'));
    const url = new URL(page.url());
    // What the mock API stored (src/mock/checkpointStore.ts): the canvas without the behaviour nodes, which sit in Nexo's
    // member (followUpCard), with their settings.
    const stored = await page.evaluate(id => JSON.parse(sessionStorage.getItem('nexo-mock-checkpoints-v1')).find(c => c.record.id === id), url.searchParams.get('checkpoint'));
    assert.equal(stored.state.nodes.filter(n => /^nexo_behaviour-/.test(n.instance?.source ?? '')).length, 0);
    const cards = Object.values(stored.nexo.nodes).map(n => n.followUpCard?.node).filter(Boolean);
    assert.deepEqual(cards.map(n => n.instance.source).sort(), placed.map(n => n.source).sort());
    assert.equal(cards.find(n => n.instance.source === 'nexo_behaviour-group-dots').instance.inputs.behaviour, 'B3');
    assert.equal(stored.dataset.datasetKind, 'behaviour');
    // The mock's checkpoint store lives in this tab's sessionStorage: reopen in the same tab, as a reload does.
    const reopened = page;
    await reopened.goto(`${base}/nexo/?checkpoint=${encodeURIComponent(url.searchParams.get('checkpoint'))}`);
    await reopened.locator('#canvas-host').waitFor();
    await drawn(reopened, 4);
    const again = await nodes(reopened);
    assert.deepEqual(again.map(n => n.source).sort(), placed.map(n => n.source).sort());
    assert.equal(again.find(n => n.source === 'nexo_behaviour-group-dots').inputs.behaviour, 'B3');
    assert.match(await reopened.locator('.status-band .dataset-summary').textContent(), /cells · \d+ samples · \d+ subjects/);
    assert.equal(await reopened.locator('[data-cohort-trigger]').count(), 0);
    const member = await reopened.evaluate(() => window.__nexo.handle.getSession().nexo);
    assert.equal(member?.nodes ? Object.values(member.nodes).some(n => n.followUpCard) : false, false, 'the live member holds no saved copy');
    console.log(`PASS behaviour ${name} save-reopen`);

    assert.deepEqual(errors.filter(e => !/Failed to load resource/.test(e)), []); console.log(`PASS behaviour ${name} no-console-errors`);
    await context.close();
  } finally { await browser.close(); }
}
(async () => {
  let p;
  try { p = await port(); }
  catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') { console.log(`SKIP behaviour Playwright: ${e.message}`); return; } throw e; }
  run('sh', ['scripts/vendor-plotly.sh']);
  run('npm', ['run', 'build'], { VITE_API_MOCK: '1' });
  const pw = require(require.resolve('@playwright/test', { paths: [ci] }));
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(p), '--strictPort'], { cwd: nexo, stdio: 'ignore' });
  const base = `http://127.0.0.1:${p}`;
  const deadline = Date.now() + 30000;
  while (true) {
    try { const r = await fetch(`${base}/nexo/`); if (r.ok) break; } catch {}
    if (Date.now() > deadline) throw new Error('preview server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  for (const name of (process.env.NEXO_BROWSERS || 'chromium,webkit').split(',')) await browserTests(pw, name, base);
  console.log('behaviour OK');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server?.kill());
