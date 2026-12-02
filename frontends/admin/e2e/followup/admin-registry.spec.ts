import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const enabled = process.env.FOLLOWUP_E2E === "1" && Boolean(process.env.FOLLOWUP_BASE_URL);
const badPaste = readFileSync(path.resolve(__dirname, "../../../../tests/dual-ui/fixtures/followup-bad-paste.tsv"), "utf8");
test.skip(!enabled, "Set FOLLOWUP_E2E=1 and FOLLOWUP_BASE_URL to run against staging.");

test("Admin identifies each planted follow-up mistake by row and field", async ({ page }) => {
  const order = process.env.FOLLOWUP_ORDER_CODE;
  expect(order, "Set FOLLOWUP_ORDER_CODE to a synthetic Received/Registered order with no conflicting sample names.").toBeTruthy();
  const registry = new URL("/admin/sample-registry", process.env.FOLLOWUP_BASE_URL);
  registry.searchParams.set("order", order!);
  await page.goto(registry.href);
  await page.getByRole("textbox", { name: /paste from excel/i }).fill(badPaste);
  await page.getByRole("button", { name: /add rows/i }).click();

  const grid = page.getByRole("table", { name: /samples to register/i });
  await expect(grid.getByRole("row")).toHaveCount(8); // Header + seven data rows.
  // Duplicate/baseline rules concern the patient/time pair; either member may own the annotation.
  // The empty patient and noncanonical time spelling must attach to their own specific fields.
  const mistakes = [
    { row: 3, fields: "PatientTerm|TimePointTerm", value: "P01_D7_repeat" },
    { row: 4, fields: "PatientTerm", value: "Unassigned_D1" },
    { row: 6, fields: "TimePointTerm", value: "P05_Day7" },
    { row: 7, fields: "PatientTerm|TimePointTerm", value: "P08_D1" },
  ];
  const annotated = grid.locator("[aria-describedby]");
  for (const mistake of mistakes) {
    await expect(grid.getByRole("textbox", { name: `Row ${mistake.row} FullName`, exact: true })).toHaveValue(mistake.value);
    const field = grid.getByRole("textbox", { name: new RegExp(`^Row ${mistake.row} (?:${mistake.fields})$`) }).and(annotated);
    await expect(field, `Exactly one annotated field for planted mistake on row ${mistake.row}`).toHaveCount(1);
    await expect(field).toHaveAccessibleDescription(/\S/);
  }
  await expect(grid.getByRole("textbox").and(annotated)).toHaveCount(4);
  const issues = page.getByRole("region", { name: /fix before saving/i }).getByRole("listitem");
  await expect(issues).toHaveCount(4);
  for (const { row } of mistakes) await expect(issues.filter({ hasText: new RegExp(`\\bRow\\s+${row}\\b`, "i") })).toHaveCount(1);
  // Review only: never save the deliberately invalid paste.
});
