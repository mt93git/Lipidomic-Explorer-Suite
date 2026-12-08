// P1 and P4 of the 2026-12-04 visual proposal (bigger type, touch targets), read from the stylesheets themselves:
// the 4 December sweep measured 10 px text inside the page on 199 of 223 screenshots, a median of 30 controls under
// 44 px per phone screen, and 13 px check boxes.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(process.cwd(), "src");
const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? cssFiles(join(dir, entry.name)) : entry.name.endsWith(".css") ? [join(dir, entry.name)] : []);
const read = (path: string) => readFileSync(join(src, path), "utf8");
// Innermost rules only ("selector { declarations }"), so a rule inside @media is read with its own selector.
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(match => ({ selector: match[1].trim(), body: match[2] }));
const rule = (css: string, selector: string) => rules(css).find(item => item.selector === selector)?.body ?? "";

describe("type scale", () => {
  it("body text is 16 px and the two small tokens are 13 and 14 px", () => {
    expect(read("app/tokens.css")).toMatch(/--text-xs: 13px;/);
    expect(read("app/tokens.css")).toMatch(/--text-sm: 14px;/);
    expect(rule(read("app/globals.css"), "body")).toMatch(/font-size: 16px;/);
  });

  it("no stylesheet sets a font size under 13 px, except the ADMIN and CLIENT PORTAL badge at 12 px and the printed box map", () => {
    const small = cssFiles(src).flatMap(file => rules(readFileSync(file, "utf8")).flatMap(({ selector, body }) =>
      [...body.matchAll(/font-size: *([0-9.]+)px/g)].map(match => Number(match[1]))
        .filter(size => size < 13).map(size => `${relative(src, file).split(sep).join("/")} ${selector} ${size}`)));
    // The box map is printed on paper and keeps the sizes that fit 81 positions on a page.
    expect(small).toEqual(["app/(workspace)/storage/print/print.module.css .position 11", "app/(workspace)/storage/print/print.module.css .code 9", "app/globals.css .badge 12"]);
  });

  it("buttons are 16 px bold, and breadcrumbs are 14 px in the text face, not capitals", () => {
    const globals = read("app/globals.css");
    expect(rule(globals, ".button")).toMatch(/font-size: 16px;/);
    expect(rule(globals, ".button")).toMatch(/font-weight: 700;/);
    expect(rule(globals, ".eyebrow")).toMatch(/font-size: var\(--text-sm\);/);
    expect(rule(globals, ".eyebrow")).not.toMatch(/uppercase/);
    expect(globals).not.toMatch(/\.mono, \.eyebrow,/);
  });
});

describe("touch targets", () => {
  const targets = ".button, button, select, input:not([type=\"checkbox\"]):not([type=\"radio\"]):not([type=\"hidden\"]):not([type=\"range\"]):not([type=\"file\"])";
  it("buttons, inputs and selects are at least 44 px tall, and 48 px on a phone", () => {
    const globals = read("app/globals.css");
    const all = rules(globals).filter(item => item.selector === targets).map(item => item.body);
    expect(all.some(body => /min-height: 44px;/.test(body))).toBe(true);
    expect(all.some(body => /min-height: 48px;/.test(body))).toBe(true);
    expect(globals).toMatch(new RegExp(`@media \\(max-width: 760px\\) \\{\\s*${targets.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{ min-height: 48px; \\}`));
  });

  it("check boxes and radio buttons are drawn at 22 px", () => {
    expect(rule(read("app/globals.css"), "input[type=\"checkbox\"], input[type=\"radio\"]")).toMatch(/width: 22px; height: 22px;/);
  });

  it("sidebar links are 44 px tall", () => {
    expect(rule(read("app/globals.css"), ".nav-link")).toMatch(/min-height: 44px;/);
  });
});
