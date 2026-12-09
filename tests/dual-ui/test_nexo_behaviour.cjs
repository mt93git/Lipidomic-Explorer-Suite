// Nexo for behaviour datasets, phase P5b (docs/integration/nexo-behaviour/CONTEXT.md), against the mock API: the mock's
// released behaviour dataset (synthetic STD900, src/mock/behaviour.ts, the fixture's numbers) opens on its read-only
// Prepare screen, then its quality check (cells per sample, minutes by condition, the positions note), then the canvas,
// whose shell has no Targeted lipids, analysis settings, session palette or Diagnostics and whose band reads cells,
// samples and subjects; the Library offers the six behaviour groups and no lipid group; one card of each level is added
// and draws; the Inspector's Data tab changes a card, its Stats tab shows the API's median and range (no test); the Day
// and Patient lenses redraw the cards that follow them; the board is saved and reopened from its checkpoint.
// P5b review fix (G7): Start marks the behaviour row and keeps the lipid rows; Prepare counts each patient once for the
// condition it names; the quality check's flagged samples are a table the keyboard reaches; Stats marks low samples
// and Diagnosis pending; the CSV is downloaded, named for the card and without the patients the plot leaves out; the
// Patient lens marks its patient on the trajectories; save and reopen ask for no shared project; a 390 px phone opens
// the board on its first card with every word at 11 px or more.
// node tests/dual-ui/test_nexo_behaviour.cjs      (NEXO_BROWSERS=chromium limits the run; NEXO_PLOTLY_JS for the build)
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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

    // 0. Start lists the behaviour dataset beside the lipid ones (mock flag), and a lipid row is unchanged: the behaviour
    // row is marked Behaviour (P5b review G7.6), the lipid rows are still there and carry no such mark.
    await page.goto(`${base}/nexo/`); await page.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor();
    await page.getByText('STD900', { exact: false }).first().waitFor();
    const releasedRows = page.locator('section[aria-labelledby=start-released] li');
    const behaviourRow = releasedRows.filter({ hasText: 'STD900' }).first();
    assert.match(await behaviourRow.textContent(), /STD900 · v1 New Behaviour/);
    assert.match(await behaviourRow.textContent(), /Released /);
    const lipidRows = await releasedRows.filter({ hasText: /ORD\d+ · v\d/ }).allTextContents();
    assert.ok(lipidRows.length >= 1, 'the lipid rows stay on Start');
    for (const row of lipidRows) { assert.doesNotMatch(row, /Behaviour/); assert.match(row, /Released .* · (opens after one preparation step|the lab prepares it first)/); }
    console.log(`PASS behaviour ${name} start-lists-dataset`);

    // 1. The Admin's link opens the read-only behaviour Prepare: groups, days and undated draws, conditions, the rules.
    await page.goto(`${base}/nexo/?dataset=${DATASET}`);
    const prep = page.locator('.behaviour-entry');
    await prep.getByRole('heading', { name: 'Prepare STD900 · v1', level: 1 }).waitFor();
    const groups = await prep.getByRole('group', { name: 'Groups' }).locator('.behaviour-list b').allTextContents();
    assert.deepEqual(groups, ['Healthy donor', 'Hospitalized control', 'Severe sepsis', 'Septic shock']);
    // Unique patients per group for the named condition, by the first draw with it (G7.2); Diagnosis pending apart.
    assert.match(await prep.getByRole('group', { name: 'Groups' }).textContent(), /Patients per group in.*Control/);
    assert.match(await prep.getByRole('group', { name: 'Groups' }).textContent(), /Diagnosis pending: 1 pending, not in groups/);
    assert.deepEqual(await prep.getByRole('group', { name: 'Visits' }).locator('.behaviour-list b').allTextContents(), ['D0', 'D2', 'D5']);
    assert.match(await prep.getByRole('group', { name: 'Visits' }).textContent(), /\d+ undated draws?/);
    assert.deepEqual(await prep.locator('.behaviour-chips li').allTextContents(), ['Control', 'LTB4+fMLP', 'TL0259']);
    const rules = await prep.getByRole('group', { name: 'How Nexo summarises' }).locator('.behaviour-rules').textContent();
    // The draws without behaviour (withheld or nothing exported) are listed with their reasons (P5BNEON-9).
    const lost = await prep.getByRole('group', { name: 'Draws without behaviour' }).textContent();
    assert.match(lost, /PX-\d+ · D\d+: no behaviour, the Atlas withheld this draw/);
    assert.match(rules, /counts once/); assert.match(rules, /Median and range only/); assert.match(rules, /fewer than 30 cells/);
    // Nothing to set: the only control picks which condition the group counts are for (a view, never a setting), and
    // the counts follow it, each patient once (G7.2).
    assert.equal(await prep.locator('input, textarea').count(), 0, 'Prepare has no setting to change');
    const countsIn = prep.getByLabel('Condition for the group counts');
    assert.equal(await prep.locator('select').count(), 1);
    const perGroup = () => prep.getByRole('group', { name: 'Groups' }).textContent();
    const inControl = await perGroup();
    await countsIn.selectOption('LTB4+fMLP');
    assert.notEqual(await perGroup(), inControl);
    await countsIn.selectOption('Control');
    assert.match(await prep.locator('.facts').textContent(), /Minimum cells30/);
    assert.equal(await page.locator('.entry-page nav').getByText('Diagnostics').count(), 0, 'no Diagnostics step');
    console.log(`PASS behaviour ${name} prepare-read-only`);

    // 2. The quality check: two charts from /quality, the positions note, Open the Canvas.
    await page.getByRole('button', { name: 'Go to the quality check' }).click();
    const check = page.locator('.behaviour-check');
    await check.getByRole('heading', { name: 'Quality check', level: 1 }).waitFor();
    await check.locator('.behaviour-plot .main-svg').nth(1).waitFor();
    assert.deepEqual(await check.locator('.check-cards > section > h2').allTextContents(),
      ['Cells per sample', 'Minutes by condition', 'Flagged samples', 'Draws without behaviour', 'Positions agree']);
    assert.match(await check.getByRole('heading', { name: 'Cells per sample' }).locator('..').textContent(), /low samples? \(fewer than 30 cells\): marked and kept/);
    assert.equal((await check.locator('.behaviour-positions').textContent()).trim(), 'Not available: positions are pooled in the dataset.');
    // The flagged samples (G7.7): a table the keyboard reaches, naming every low sample and every sample without minutes.
    const fixtureQuality = require(path.join(nexo, 'src/mock/behaviourFixture.json')).quality;
    const flagged = check.locator('.behaviour-table[role=region][tabindex="0"]');
    await flagged.waitFor();
    const flaggedRows = await flagged.locator('tbody tr').allTextContents();
    assert.equal(flaggedRows.filter(r => /low/.test(r)).length, fixtureQuality.cellsPerSample.filter(r => r.low).length);
    assert.equal(flaggedRows.filter(r => /no minutes/.test(r)).length, fixtureQuality.minutes.filter(r => r.minutes === null).length);
    for (const row of flaggedRows) assert.match(row, /^PX-\d+ · /);
    await page.locator('.behaviour-check h1').first().click();
    let reached = false;
    for (let i = 0; i < 60 && !reached; i++) { await page.keyboard.press('Tab'); reached = await flagged.evaluate(el => el === document.activeElement); }
    assert.ok(reached, 'Tab reaches the flagged samples');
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
    // No Figure page workflow on a behaviour board (G7.3): no Finish plot in a card's menu, no Figure page in the band.
    for (const n of placed) {
      const menu = await page.locator(`.card[data-id="${n.id}"] .card-menu`).evaluate(el => [...el.querySelectorAll('button')].map(b => b.textContent));
      assert.ok(menu.includes('Duplicate') && menu.includes('Remove'), `the menu of ${n.source} keeps its entries`);
      assert.ok(!menu.some(t => /Finish|Edit figure/.test(t)), `no Finish plot on ${n.source}`);
    }
    assert.doesNotMatch(await band.textContent(), /figure page|Finish a plot/i);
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
    // TL0259: the fixture's condition with a low sample among the donors, so the Stats tab has one to mark.
    await inspector.getByLabel('Condition', { exact: true }).selectOption('TL0259');
    await page.waitForFunction(id => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text === 'B3 by group · TL0259', id('group-dots'));
    await inspector.getByRole('tab', { name: 'Stats' }).click();
    const stats = inspector.locator('[data-section=behaviour-stats]');
    await stats.locator('table').waitFor();
    assert.deepEqual(await stats.locator('thead th').allTextContents(), ['Group', 'n', 'Median', 'Range']);
    assert.ok(await stats.locator('tbody tr').count() >= 4);
    assert.match(await stats.textContent(), /No statistical test, no p-value/);
    assert.doesNotMatch(await stats.locator('table').textContent(), /p-value|p =|t-test|Wilcoxon/i);
    // n, low samples, Diagnosis pending (G7.4); no pooled "All patients" row.
    assert.match(await stats.textContent(), /low sample/i);
    assert.match(await stats.textContent(), /Diagnosis pending: \d+ patients? counted apart/);
    assert.doesNotMatch(await stats.locator('table').textContent(), /All patients/);
    // Nothing in the table is cut off (P5BNEON-4): group names and both ends of each range show whole.
    const clipped = await stats.locator('th, td').evaluateAll(cells => cells.filter(c => c.scrollWidth > c.clientWidth + 1 || getComputedStyle(c).textOverflow === 'ellipsis' && getComputedStyle(c).whiteSpace === 'nowrap' && c.scrollWidth > c.clientWidth).map(c => c.textContent));
    assert.deepEqual(clipped, [], 'no Stats cell is cut off');
    const rightEdge = await stats.evaluate(el => el.getBoundingClientRect().right);
    for (const box of await stats.locator('td').evaluateAll(cells => cells.map(c => c.getBoundingClientRect().right))) assert.ok(box <= rightEdge + 1, 'every cell inside the inspector');
    await inspector.getByRole('tab', { name: 'Export' }).click();
    // The CSV is downloaded, named for the card's title, with the rows the plot draws.
    const [download] = await Promise.all([page.waitForEvent('download'), inspector.getByRole('button', { name: 'Download rows (CSV)' }).click()]);
    // (WebKit writes the file name's spaces as underscores.)
    assert.equal(download.suggestedFilename().replaceAll('_', ' '), (await titleOf(page, id('group-dots'))) + '.csv');
    const csvLines = fs.readFileSync(await download.path(), 'utf8').trim().split(/\r?\n/);
    assert.match(csvLines[0], /patient/i);
    assert.ok(csvLines.length > 5, 'the CSV has the plot\'s rows');
    assert.doesNotMatch(csvLines.slice(1).join('\n'), /Diagnosis pending/, 'Diagnosis pending is not a group row');
    console.log(`PASS behaviour ${name} inspector`);

    // 7. The lenses: a Patient redraws the one-draw card for that patient, a Day picks that patient's draw; the
    // trajectories mark the patient without a new title; the group card says the Day lens is not applied.
    // The fixture's patients: one with a D2 draw, one with only an undated draw (synthetic, src/mock/behaviourFixture.json).
    const draws = require(path.join(nexo, 'src/mock/behaviourFixture.json')).summary.drawList.filter(d => d.status === 'exported');
    const withD2 = draws.find(d => d.day === 2).patient, undatedOnly = draws.find(d => draws.filter(x => x.patient === d.patient).every(x => x.day === null)).patient;
    await page.getByLabel('Patient', { exact: true }).selectOption(withD2);
    await page.waitForFunction(([id, p]) => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text?.startsWith('Mix by condition · ' + p), [id('mix-sample'), withD2], { timeout: 15000 });
    // The trajectories mark the Patient lens's patient: that patient's line at full strength, every other one muted.
    await page.waitForFunction(([id, p]) => { const data = window.__nexo.handle.presentedPlot(id)?.figure?.data ?? [];
      const own = data.filter(t => t.name === p), others = data.filter(t => /^PX-/.test(String(t.name)) && t.name !== p);
      return own.length > 0 && own.every(t => (t.opacity ?? 1) === 1) && others.length > 0 && others.every(t => (t.opacity ?? 1) < 1); }, [id('trajectories'), withD2], { timeout: 15000 });
    await page.getByLabel('Day', { exact: true }).selectOption('D2');
    await page.waitForFunction(([id, p]) => window.__nexo.handle.presentedPlot(id)?.figure?.layout?.title?.text === 'Mix by condition · ' + p + ' · D2', [id('mix-sample'), withD2], { timeout: 15000 });
    await page.waitForFunction(id => /Day lens not applied/.test(JSON.stringify(window.__nexo.handle.presentedPlot(id)?.figure?.layout?.annotations ?? [])), id('group-dots'), { timeout: 15000 });
    await page.getByLabel('Patient', { exact: true }).selectOption(undatedOnly);
    await page.waitForFunction(([id, p]) => JSON.stringify(window.__nexo.handle.presentedPlot(id)?.figure?.layout?.annotations ?? []).includes(p + ' has no draw at D2 (Day lens not applied)'), [id('mix-sample'), undatedOnly], { timeout: 15000 });
    assert.match(await titleOf(page, id('trajectories')), /^B1 over visits/);

    assert.match(await layoutOf(page, id('cells')), /Cells per sample/);
    console.log(`PASS behaviour ${name} lenses`);

    // 8. Save (autosave's flush, as the toolbar's save does) and reopen from the checkpoint: the same cards, drawn, the
    // B3 choice kept, kept in Nexo's checkpoint member (followUpCard) and never sent to Team; no shared project is asked
    // for or joined (a behaviour board opens alone, G7.5).
    const projectCalls = []; context.on('request', r => { if (/\/projects(\/|\?|$)/.test(new URL(r.url()).pathname + new URL(r.url()).search)) projectCalls.push(r.url()); });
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
    assert.equal(new URL(reopened.url()).searchParams.has('project'), false, 'no shared project in the link');
    assert.deepEqual(projectCalls, [], 'no shared project asked for');
    console.log(`PASS behaviour ${name} save-reopen`);

    // 9. A phone (390 px): the saved board opens view only on its first card at a readable zoom, every word of the
    // card's plot at 11 px or more on screen (G7.7), not at about 30 % from the board's corner.
    await reopened.setViewportSize({ width: 390, height: 844 });
    await reopened.goto(`${base}/nexo/?checkpoint=${encodeURIComponent(url.searchParams.get('checkpoint'))}`);
    await reopened.locator('#canvas-host').waitFor();
    // Only the card in view draws (the others are culled off screen): wait for the board, fit it, then one figure.
    await reopened.waitForFunction(() => window.__nexo?.handle?.getSession().canvas.nodes.length >= 4, null, { timeout: 30000 });
    await reopened.evaluate(() => window.__nexo.handle.fit());
    await reopened.waitForFunction(() => document.querySelector('.card .main-svg text'), null, { timeout: 30000 });
    await reopened.waitForTimeout(800);
    const phone = await reopened.evaluate(() => {
      const nodes = window.__nexo.handle.getSession().canvas.nodes, cards = [...document.querySelectorAll('.card')], vp = document.querySelector('#viewport').getBoundingClientRect();
      // The card the board opens on: the one at the top left of the canvas.
      const first = cards.map(el => ({ el, r: el.getBoundingClientRect(), node: nodes.find(n => n.id === el.dataset.id) })).filter(c => c.node && c.r.width > 0)
        .sort((a, b) => Math.hypot(a.r.left - vp.left, a.r.top - vp.top) - Math.hypot(b.r.left - vp.left, b.r.top - vp.top))[0];
      const scale = first.r.width / first.node.width;
      const sizes = [...first.el.querySelectorAll('.main-svg text')].filter(t => t.textContent.trim()).map(t => parseFloat(getComputedStyle(t).fontSize));
      return { scale, left: first.r.left - vp.left, top: first.r.top - vp.top, texts: sizes.length, smallest: Math.min(...sizes) * scale };
    });
    assert.ok(phone.texts > 0, 'the first card draws its plot');
    assert.ok(phone.smallest >= 10.99, `smallest text on screen ${phone.smallest.toFixed(2)} px (zoom ${phone.scale.toFixed(2)})`);
    assert.ok(phone.left >= 0 && phone.left <= 16 && phone.top >= 0 && phone.top <= 16, `the first card starts at the top left (${Math.round(phone.left)}, ${Math.round(phone.top)} px)`);
    console.log(`PASS behaviour ${name} phone-readable-zoom`);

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
