// P5 to P10 of the 2026-12-04 visual proposal, read from the stylesheets (the screens themselves are covered by the
// page tests and by the demo sweep).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(process.cwd(), "src");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(match => ({ selector: match[1].trim(), body: match[2] }));
const rule = (css: string, selector: string) => rules(css).find(item => item.selector === selector)?.body ?? "";

describe("P8: no page wider than a 390 px phone", () => {
  // The sweep measured Roles & permissions at 742 px and Release at 414 px: the tables scrolled in their box, but the
  // screen-reader text in their cells (position: absolute) escaped a box that was not positioned.
  it("the wide tables' scroll boxes hold their absolutely positioned text", () => {
    expect(rule(read("app/(workspace)/roles-permissions/roles.module.css"), ".scroll")).toMatch(/position: relative;/);
    expect(rule(read("app/(workspace)/release/release.module.css"), ".scroll")).toMatch(/position: relative;/);
  });
});

describe("P9: movement that answers", () => {
  const globals = () => read("app/globals.css");
  it("buttons ease their colour in 150 ms and press in slightly", () => {
    expect(rule(globals(), ".button, button")).toMatch(/transition: background-color \.15s ease, border-color \.15s ease, color \.15s ease, filter \.15s ease, transform \.15s ease;/);
    expect(rule(globals(), ".button:active:not(:disabled), button:active:not(:disabled)")).toMatch(/transform: scale\(\.98\);/);
  });
  it("a success or error notice rises into place in 300 ms", () => {
    expect(rule(globals(), ".notice.success, .notice.error")).toMatch(/animation: notice-in \.3s cubic-bezier\(\.2, \.8, \.2, 1\) both;/);
    expect(globals()).toMatch(/@keyframes notice-in \{ from \{ opacity: 0; transform: translateY\(6px\); \} to \{ opacity: 1; transform: none; \} \}/);
  });
  it("all of it stops when the system asks for reduced motion", () => {
    expect(globals()).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ scroll-behavior: auto !important; animation: none !important; transition: none !important; \}/);
  });
});

describe("P10: a dark theme from the same tokens", () => {
  const tokens = () => read("app/tokens.css");
  const NAMES = ["paper", "surface", "subtle", "tint", "ink", "muted", "line", "field-line", "accent-line", "blue", "on-accent", "navy",
    "ok", "ok-tint", "ok-line", "danger", "danger-tint", "danger-line", "warning", "warning-tint", "warning-line"];
  // Since the project owner's 2026-12-04 decision the light palette is the default and the night one is chosen (Dark, or
  // System when the system is dark), on screen only; tests/theme-fixes.test.tsx covers the picker.
  it("declares every colour token once for light (and paper) and again for the chosen night palette", () => {
    const css = tokens();
    expect(css).toMatch(/:root, \.paper \{[^}]*color-scheme: light;/);
    const light = css.slice(0, css.indexOf("@media screen {"));
    const dark = css.slice(css.indexOf("@media screen {"), css.indexOf("@media screen and (prefers-color-scheme: dark)"));
    for (const name of NAMES) {
      expect(light, name).toMatch(new RegExp(`--${name}: #[0-9a-f]{6};`));
      expect(dark, name).toMatch(new RegExp(`--${name}: #[0-9a-f]{6};`));
    }
  });
  it("leaves no white or hand-written light background in the stylesheets outside the top bar and print", () => {
    const files = ["app/globals.css", "app/samples.css", "components/directory.module.css", "components/study.module.css", "components/pipeline.module.css",
      "app/(workspace)/release/release.module.css", "app/(workspace)/people/people.module.css"];
    for (const file of files) {
      const offenders = rules(read(file)).filter(({ selector, body }) => !/topbar|view-switch|search|scope|avatar|user-|sign-out|menu-button|badge|skip-link/.test(selector)
        && /background(-color)?: *(white|#fff\b|#ffffff\b|#f[0-9a-f]{5}\b)/i.test(body)).map(({ selector }) => `${file} ${selector}`);
      expect(offenders).toEqual([]);
    }
  });
});
