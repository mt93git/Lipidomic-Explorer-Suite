// Step 2 of the plan to close the distance with the prototype (2026-12-04): the prototype's components once, for every
// screen, read from the stylesheets and components. And one drawn chevron everywhere (the project owner: "Ojo con los
// chevron, se ven mal"): native select arrows and the ▾ ▴ ⌄ characters were each drawn differently.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(process.cwd(), "src");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const files = (dir: string, ext: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name), ext) : entry.name.endsWith(ext) ? [join(dir, entry.name)] : []);
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));
const rule = (css: string, selector: string) => rules(css).filter(item => item.selector === selector).map(item => item.body).join(" ");

describe("one drawn chevron", () => {
  it("no component writes a chevron character any more", () => {
    const offenders = files(src, ".tsx").filter(file => /[▾▴⌄]/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
  it("the chevron is a mask in the text colour, turned when its control is open", () => {
    const globals = read("app/globals.css");
    expect(rule(globals, ".chev")).toMatch(/background: currentColor;/);
    expect(rule(globals, ".chev")).toMatch(/mask: var\(--chev-mask\) no-repeat center \/ contain;/);
    expect(globals).toMatch(/\n\[aria-expanded="true"\] > \.chev, details\[open\] > summary \.chev, \.chev\[data-open\] \{ transform: rotate\(180deg\); \}/);
  });
  it("selects draw the same chevron, in both themes", () => {
    const globals = read("app/globals.css");
    const select = rule(globals, "select");
    expect(select).toMatch(/appearance: none;/);
    expect(select).toMatch(/background-image: var\(--select-chev\) !important;/);
    const tokens = read("app/tokens.css");
    expect(tokens.match(/--select-chev: url\("data:image\/svg\+xml/g)?.length).toBe(3); // light, dark, system-dark
  });
});

describe("the prototype's components", () => {
  const globals = () => read("app/globals.css");
  it("cards: larger corners and a soft two-layer shadow on a light grey page", () => {
    const tokens = read("app/tokens.css");
    expect(tokens).toMatch(/--radius: 14px;/);
    expect(tokens).toMatch(/--shadow: 0 1px 2px rgb\(22 34 48 \/ 6%\), 0 6px 20px rgb\(22 34 48 \/ 6%\);/);
    expect(tokens).toMatch(/:root, \.paper \{[^}]*--paper: #f4f6f7;/);
  });
  it("section titles inside cards are 20 px bold sans; page titles stay in the serif", () => {
    expect(rule(globals(), ".panel h2, .panel-heading h2")).toMatch(/font-family: var\(--font-body\), "Nunito Sans", sans-serif; font-size: 20px; font-weight: 800;/);
  });
  it("table headers are sentence case in the text face, everywhere", () => {
    for (const [file, selector] of [["components/directory.module.css", ".table th"], ["app/samples.css", ".registry-table thead th"],
      ["app/(workspace)/audit-log/audit.module.css", ".events th"], ["app/(workspace)/people/people.module.css", ".tablePanel .table th"],
      ["app/(workspace)/name-dictionary/proposal-table.module.css", ".table th"], ["app/(workspace)/instruments-panels/instruments-panels.module.css", ".table thead th"],
      ["app/(workspace)/release/release.module.css", ".preview th"]] as const) {
      const body = rule(read(file), selector);
      expect(body, `${file} ${selector}`).not.toMatch(/uppercase|font-mono/);
    }
  });
  it("buttons and fields have 10 px corners; chips and pills are rounded", () => {
    expect(rule(globals(), ".button")).toMatch(/border-radius: 10px;/);
    expect(rule(globals(), ".field input")).toMatch(/border-radius: 10px;/);
    expect(rule(read("app/samples.css"), ".field select, .field textarea")).toMatch(/border-radius: 10px;/);
    for (const selector of [".pill", ".chip", ".filter-chip"]) expect(rule(globals(), selector), selector).toMatch(/border-radius: 999px;/);
  });
  it("the sidebar groups read in sentence case without the diamond marks, and the top bar is slimmer", () => {
    expect(rule(globals(), ".nav-heading")).toMatch(/text-transform: lowercase;/);
    expect(rule(globals(), ".nav-heading::first-letter")).toMatch(/text-transform: uppercase;/);
    // The diamonds are gone; drawn icons replace them (tests/nav-icons.test.tsx).
    expect(read("components/app-shell.tsx")).not.toMatch(/nav-mark/);
    expect(rule(globals(), ".topbar")).toMatch(/padding: 10px 24px;/);
  });
  it("directory cards carry their title inside a white card, not on a grey band", () => {
    const body = rule(read("components/directory.module.css"), ".boxTitle");
    expect(body).toMatch(/background: var\(--surface\);/);
    expect(body).toMatch(/font-size: 20px;/);
  });
  it("search fields carry a magnifier", () => {
    expect(rule(globals(), 'input[type="search"]')).toMatch(/background-image: var\(--search-icon\);/);
    expect(read("app/tokens.css").match(/--search-icon: url\("data:image\/svg\+xml/g)?.length).toBe(3);
  });
});

// The project owner (2026-12-04): "el logo no debería ser subrayable, el logout se ve feo así... falta el logo de la web
// de steph de libreros-lab.com".
describe("brand and sign out", () => {
  const globals = () => read("app/globals.css");
  it("the brand never underlines; Sign out is a quiet button on one line", () => {
    expect(rule(globals(), ".brand:hover, .brand:focus-visible")).toMatch(/text-decoration: none;/);
    const signOut = rule(globals(), ".sign-out");
    expect(signOut).toMatch(/white-space: nowrap;/);
    expect(signOut).toMatch(/text-decoration: none;/);
    expect(signOut).toMatch(/border: 1px solid #7d90a3;/);
  });
  it("the Libreros Lab logo (from libreros-lab.com) leads the brand in the app and on every signed-out page", () => {
    for (const file of ["components/app-shell.tsx", "app/sign-in/page.tsx", "app/forgot-password/page.tsx", "app/reset-password/page.tsx", "app/activate/page.tsx", "app/invite/[token]/page.tsx", "app/request-access/page.tsx"])
      expect(read(file), file).toMatch(/<LabLogo \/><span className="brand-name">/);
    const logo = read("components/lab-logo.tsx");
    expect(logo).toMatch(/alt="Libreros Lab"/);
    for (const asset of ["libreros-lab.webp", "libreros-lab-mark.webp"]) expect(existsSync(resolve(process.cwd(), "public/brand", asset)), asset).toBe(true);
  });
});
