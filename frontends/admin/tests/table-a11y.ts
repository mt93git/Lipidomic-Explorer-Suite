// Shared checks of the 2026-12-04 audit (A1-11, A1-13) for tables, used by the page tests.
import { screen } from "@testing-library/react";
import { expect } from "vitest";

// The roles a table that stacks on a phone writes out (display: block or flex makes browsers drop the implicit ones).
export function keepsTableRoles(table: HTMLElement) {
  expect(table).toHaveAttribute("role", "table");
  table.querySelectorAll("thead, tbody").forEach(group => expect(group).toHaveAttribute("role", "rowgroup"));
  table.querySelectorAll("tr").forEach(row => expect(row).toHaveAttribute("role", "row"));
  table.querySelectorAll("thead th").forEach(heading => expect(heading).toHaveAttribute("role", "columnheader"));
  table.querySelectorAll("tbody td").forEach(cell => expect(cell).toHaveAttribute("role", "cell"));
}

// A labelled scroll frame a keyboard can reach, around the table.
export function inScrollFrame(table: HTMLElement, name: string) {
  const frame = screen.getByRole("region", { name });
  expect(frame).toHaveAttribute("tabindex", "0");
  expect(frame).toContainElement(table);
}
