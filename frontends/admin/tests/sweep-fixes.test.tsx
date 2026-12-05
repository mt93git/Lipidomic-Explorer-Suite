// The full visual sweep of 2026-12-05 (six widths, light and dark, automatic checks; the project owner: "Sí, barrido
// completo"): the fixes it found outside the screens of PRs 153 and 154. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("sweep fixes", () => {
  it("Receive a tube's clients are a grid of equal buttons 12 px apart, not buttons that touch", () => {
    expect(read("src/app/(workspace)/receive/page.tsx")).toMatch(/<ul className=\{styles\.clientPicker\} aria-label="Clients">/);
    const css = read("src/components/study.module.css");
    expect(css).toMatch(/\n\.clientPicker \{ list-style: none; display: grid; grid-template-columns: repeat\(auto-fill, minmax\(200px, 1fr\)\); gap: 12px;/);
    expect(css).toMatch(/\n\.clientPicker :global\(\.button\) \{ width: 100%; min-height: 48px;/);
  });
  it("Pipeline's client filters line up in columns of one width", () => {
    expect(read("src/app/globals.css")).toMatch(/\n\.client-strip \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(160px, 1fr\)\); gap: 8px; \}/);
  });
  it("an instrument's count field is at least 3 characters wide (it was 8 px wide with one digit)", () => {
    expect(read("src/app/(workspace)/instruments-panels/instruments-panels.module.css")).toMatch(/\.count \{[^}]*min-width: 3ch;/);
  });
});
