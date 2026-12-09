// Screenshots of the behaviour dataset in Nexo (phase P5b item 8), on the mock build (synthetic STD900): the behaviour
// Prepare, its quality check, and the canvas with one card of each level (whole dataset, one patient at one draw, groups,
// one patient over visits), at 390, 768, 1024, 1280, 1440 and 1920 px, light and dark colour scheme, saved under
// docs/integration/nexo-behaviour/screens/. Each shot is checked for horizontal overflow and for controls stuck together
// (two visible controls overlapping, or side by side less than 2 px apart); the findings go to screens/REPORT.md.
// node tests/dual-ui/capture_nexo_behaviour.cjs      (NEXO_DIST=<a VITE_API_MOCK=1 build> skips the build)
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const nexo = path.join(root, 'frontends/nexo');
const ci = path.join(root, 'tests/browser/ci');
const out = path.join(root, 'docs/integration/nexo-behaviour/screens');
const DATASET = '6b1e9d3a-2c4f-4e8a-9d17-3a5b7c9e0900';
const WIDTHS = [390, 768, 1024, 1280, 1440, 1920], THEMES = ['light', 'dark'];
const LEVELS = { dataset: 'Cells per sample', sample: 'Mix by condition', group: 'Share by group', visit: 'Behaviour over visits' };
let server;
const port = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

// Horizontal overflow of the page, and pairs of visible controls that overlap or touch side by side.
function inspect() {
  const vw = window.innerWidth, findings = [];
  if (document.documentElement.scrollWidth > vw + 1) findings.push(`page scrolls sideways (${document.documentElement.scrollWidth} px > ${vw} px)`);
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < window.innerHeight; };
  const controls = [...document.querySelectorAll('button, select, input, a[href], [role=tab]')].filter(el => visible(el) && !el.closest('.js-plotly-plot, [aria-hidden=true], .companion-pop, .card'));
  const name = el => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  for (const el of controls) { const r = el.getBoundingClientRect(); if (r.right > vw + 1 && !el.closest('[class*=scroll], .tablist, .tile-grid, .library-filters, .library')) findings.push(`"${name(el)}" runs past the right edge (${Math.round(r.right)} px)`); }
  // A control is boxed when it draws a border or a background of its own; borderless toolbar text buttons sit flush by design.
  const boxed = el => { const s = getComputedStyle(el), clear = c => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
    return (parseFloat(s.borderTopWidth) > 0 && !clear(s.borderTopColor) && s.borderTopStyle !== 'none') || !clear(s.backgroundColor); };
  for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
    const a = controls[i], b = controls[j]; if (a.contains(b) || b.contains(a)) continue;
    const r = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    const rows = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top), gap = Math.max(q.left - r.right, r.left - q.right);
    if (gap >= 0 && !(boxed(a) && boxed(b))) continue;
    if (rows > Math.min(r.height, q.height) * .5 && gap < 2 && Math.min(r.right, q.right) - Math.max(r.left, q.left) < Math.min(r.width, q.width)) findings.push(`"${name(a)}" and "${name(b)}" ${gap < 0 ? 'overlap' : 'touch'} (${Math.round(gap)} px)`);
  }
  return [...new Set(findings)];
}

(async () => {
  const dist = process.env.NEXO_DIST;
  if (!dist) {
    spawnSync('sh', ['scripts/vendor-plotly.sh'], { cwd: nexo, stdio: 'inherit' });
    const built = spawnSync('npm', ['run', 'build'], { cwd: nexo, env: { ...process.env, VITE_API_MOCK: '1' }, encoding: 'utf8' });
    if (built.status !== 0) throw new Error(built.stderr);
  }
  const pw = require(require.resolve('@playwright/test', { paths: [ci] }));
  const p = await port(), base = `http://127.0.0.1:${p}`;
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(p), '--strictPort', ...(dist ? ['--outDir', dist] : [])], { cwd: nexo, stdio: 'ignore' });
  for (let i = 0; i < 300; i++) { try { if ((await fetch(`${base}/nexo/`)).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  fs.mkdirSync(out, { recursive: true });
  const browser = await pw.chromium.launch(), report = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    try { sessionStorage.setItem('nexo-mock-behaviour', '1'); } catch {}
    document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = '.companion-pop{display:none!important}'; document.head.append(style); });
  });
  const page = await context.newPage();
  const shoot = async (name, width, theme, full) => {
    await page.waitForTimeout(1500); // the fit and Plotly's resize settle
    const file = `${name}-${width}-${theme}.png`;
    await page.screenshot({ path: path.join(out, file), fullPage: full });
    const findings = await page.evaluate(inspect);
    report.push({ file, findings }); console.log(file, findings.length ? findings.join('; ') : 'ok');
  };
  // One saved board per level, built at 1440 px (a phone opens boards view only), reopened at every width.
  const boards = {};
  for (const [level, label] of Object.entries(LEVELS)) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/nexo/?dataset=${DATASET}`);
    await page.getByRole('button', { name: 'Go to the quality check' }).click();
    await page.getByRole('button', { name: 'Open the Canvas' }).click();
    await page.locator('#canvas-host').waitFor();
    await page.locator('.library-results').getByRole('button', { name: `Add ${label}`, exact: true }).click();
    await page.waitForFunction(() => window.__nexo?.handle?.getSession().canvas.nodes.length === 1);
    await page.waitForFunction(() => { const n = window.__nexo.handle.getSession().canvas.nodes[0]; return !!window.__nexo.handle.presentedPlot(n.id)?.figure; }, null, { timeout: 30000 });
    await page.evaluate(() => window.__nexo.autosave.flush());
    await page.waitForFunction(() => new URL(location.href).searchParams.has('checkpoint'));
    boards[level] = new URL(page.url()).searchParams.get('checkpoint');
  }
  for (const theme of THEMES) for (const width of WIDTHS) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height: width < 768 ? 844 : width < 1280 ? 1000 : 900 });
    await page.goto(`${base}/nexo/?dataset=${DATASET}`);
    await page.getByRole('heading', { name: 'Prepare STD900 · v1' }).waitFor();
    await shoot('prepare', width, theme, true);
    await page.getByRole('button', { name: 'Go to the quality check' }).click();
    await page.locator('.behaviour-plot .main-svg').nth(1).waitFor();
    await shoot('check', width, theme, true);
    for (const [level, id] of Object.entries(boards)) {
      await page.goto(`${base}/nexo/?checkpoint=${encodeURIComponent(id)}`);
      await page.locator('#canvas-host').waitFor();
      await page.waitForFunction(() => { const n = window.__nexo?.handle?.getSession().canvas.nodes[0]; return n && !!window.__nexo.handle.presentedPlot(n.id)?.figure; }, null, { timeout: 30000 });
      await page.evaluate(() => { const n = window.__nexo.handle.getSession().canvas.nodes[0]; window.__nexo.handle.fit(); return n.id; });
      await shoot(`canvas-${level}`, width, theme, false);
    }
  }
  const lines = ['# Behaviour screenshots: overflow and controls stuck together', '',
    'Mock build, synthetic STD900. Checked by tests/dual-ui/capture_nexo_behaviour.cjs: the page scrolling sideways, a control past the right edge, and two visible controls (outside plots and cards) that overlap, or that are both boxed (a border or a background) and touch side by side (< 2 px); the shell’s borderless toolbar buttons sit flush by design. Nexo has no dark theme yet: the dark shots use the browser\'s dark colour scheme and look like the light ones.', '',
    '| Screenshot | Findings |', '|---|---|', ...report.map(r => `| ${r.file} | ${r.findings.length ? r.findings.join('; ').replace(/\|/g, '/') : 'none'} |`)];
  fs.writeFileSync(path.join(out, 'REPORT.md'), lines.join('\n') + '\n');
  await browser.close();
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server?.kill());
