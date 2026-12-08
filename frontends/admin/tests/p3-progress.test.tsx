// P3 of the sweep's proposals: progress you can see (research criterion C15). The project owner chose, on 2026-12-05,
// "ruedita con segundos": a slow upload shows a spinning wheel with the seconds it has taken, not a percentage. The
// wheel appears after 1 s, so a fast upload shows nothing new. New order adds a thin progress line under its four
// steps. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Waiting } from "@/components/waiting";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8").replace(/\r\n/g, "\n");

describe("P3: a wheel with seconds for slow uploads", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows nothing for the first second, then the wheel and the seconds", () => {
    render(<Waiting label="Reading the file" />);
    const slot = screen.getByRole("status");
    expect(slot).toBeEmptyDOMElement();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(slot.querySelector(".waiting")).not.toBeNull();
    expect(slot).toHaveTextContent("Reading the file… 1 s");
    act(() => { vi.advanceTimersByTime(11000); });
    expect(slot).toHaveTextContent("Reading the file… 12 s");
  });
  it("announces the label once: the seconds are hidden from screen readers", () => {
    render(<Waiting label="Reading the file" />);
    act(() => { vi.advanceTimersByTime(3000); });
    const seconds = screen.getByText("3 s");
    expect(seconds).toHaveAttribute("aria-hidden", "true");
  });
  it("Ingest results shows it while the file is parsed, and the clinical workbook while it is read", () => {
    expect(read("src/app/(workspace)/ingest-results/results-form.tsx")).toMatch(/\{pending \? <Waiting label="Reading the file" \/> : <span className="muted">/);
    expect(read("src/components/clinical-import.tsx")).toMatch(/\{reading && <Waiting label="Reading the workbook" \/>\}/);
  });
  it("the wheel is a CSS ring; under reduced motion it stands still (the global rule) and the seconds still count", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\n\.waiting::before \{ content: ""; [^}]*border-radius: 50%; animation: waiting-turn \.8s linear infinite; \}/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n {2}\*, \*::before, \*::after \{[^}]*animation: none !important;/);
  });
});

describe("P3: New order shows how far along it is", () => {
  it("a thin line under the steps, a quarter per step, hidden from screen readers (Step N of 4 says it)", () => {
    const wizard = read("src/app/(workspace)/new-order/order-wizard.tsx");
    expect(wizard).toMatch(/<div className=\{styles\.progress\} aria-hidden="true"><span style=\{\{ width: `\$\{step \* 25\}%` \}\} \/><\/div>/);
    expect(wizard).toMatch(/Step \{step\} of 4\./);
    const css = read("src/app/(workspace)/new-order/new-order.module.css");
    expect(css).toMatch(/\n\.progress \{ height: 3px; [^}]*\}/);
    expect(css).toMatch(/\n\.progress span \{ display: block; height: 100%; [^}]*transition: width \.2s ease; \}/);
  });
});
