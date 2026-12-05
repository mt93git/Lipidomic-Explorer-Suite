// The full visual sweep of 2026-12-05 (six widths, light and dark, automatic checks; the project owner: "Sí, barrido
// completo"): the fixes it found outside the screens of PRs 153 and 154. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ClientPicker } from "@/components/client-picker";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("sweep fixes", () => {
  it("Pipeline's client filters line up in columns of one width", () => {
    expect(read("src/app/globals.css")).toMatch(/\n\.client-strip \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(160px, 1fr\)\); gap: 8px; \}/);
  });
  it("an instrument's count field is at least 3 characters wide (it was 8 px wide with one digit)", () => {
    expect(read("src/app/(workspace)/instruments-panels/instruments-panels.module.css")).toMatch(/\.count \{[^}]*min-width: 3ch;/);
  });
});

// The project owner (2026-12-05), on Receive a tube's first step: "deberia ser un select... que pasa cuando hay miles?"
describe("Receive a tube's client picker", () => {
  const many = Array.from({ length: 1200 }, (_, index) => ({ id: `synthetic-${index + 1}`, name: `Synthetic Lab ${String(index + 1).padStart(4, "0")}` }));
  it("is a search field over a list of at most eight matches, however many clients there are", () => {
    render(<ClientPicker clients={[...many, { id: "example-cedar", name: "Example Cédar" }]} hrefPrefix="/receive?client=" />);
    const field = screen.getByRole("combobox", { name: "Client" });
    expect(field).toHaveFocus();
    expect(within(screen.getByRole("listbox", { name: "Clients" })).getAllByRole("option")).toHaveLength(8);
    expect(screen.getByText("Showing 8 of 1201 clients. Keep typing to narrow the list.")).toBeVisible();
    fireEvent.change(field, { target: { value: "cedar" } });
    expect(within(screen.getByRole("listbox")).getAllByRole("option").map(option => [option.textContent, option.getAttribute("href")])).toEqual([["Example Cédar", "/receive?client=example-cedar"]]);
    expect(screen.getByText("1 of 1201 clients")).toBeVisible();
    fireEvent.change(field, { target: { value: "nothing like this" } });
    expect(screen.getByText(/No client matches/)).toBeVisible();
  });
  it("moves with the arrow keys and marks the match Enter opens", () => {
    render(<ClientPicker clients={many.slice(0, 3)} hrefPrefix="/receive?client=" />);
    const field = screen.getByRole("combobox", { name: "Client" });
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(field).toHaveAttribute("aria-activedescendant", options[1].id);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(options[2]).toHaveAttribute("aria-selected", "true");
  });
});

// The page passes the picker only plain values: a function from a server page to a client component fails the page in
// the browser (it did, in the demo, before this check).
it("Receive a tube passes the picker no function", () => {
  const page = readFileSync(resolve(process.cwd(), "src/app/(workspace)/receive/page.tsx"), "utf8");
  expect(page).toMatch(/<ClientPicker clients=\{[^}]*\}\)\)\} hrefPrefix="\/receive\?client=" \/>/);
  expect(page).not.toMatch(/<ClientPicker[^>]*=\{\s*\(?\w*\)?\s*=>/);
});
