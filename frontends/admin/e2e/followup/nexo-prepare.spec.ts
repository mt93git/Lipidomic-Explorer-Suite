import path from "node:path";
import { expect, test } from "@playwright/test";

const enabled = process.env.FOLLOWUP_E2E === "1" && Boolean(process.env.FOLLOWUP_BASE_URL);
const workbook = path.resolve(__dirname, "../../../../tests/dual-ui/fixtures/followup-synthetic.xlsx");
test.skip(!enabled, "Set FOLLOWUP_E2E=1 and FOLLOWUP_BASE_URL to run against staging.");

test("Nexo reviews patient coverage in day order and confirms a paired design", async ({ page }, testInfo) => {
  const nexo = new URL(process.env.FOLLOWUP_NEXO_PATH || "/nexo-staging/", process.env.FOLLOWUP_BASE_URL);
  await page.goto(nexo.href);
  await page.getByRole("button", { name: /upload.*excel workbook/i }).click();
  const upload = page.getByRole("dialog", { name: /upload.*excel workbook/i });
  await upload.getByLabel(/excel workbook/i).setInputFiles(workbook);
  await upload.getByRole("button", { name: /continue/i }).click();
  await expect(page.getByRole("heading", { level: 1, name: /prepare/i })).toBeVisible();
  const datasetId = new URL(page.url()).searchParams.get("dataset");
  expect(datasetId).toBeTruthy();
  testInfo.annotations.push({ type: "synthetic-dataset", description: datasetId! });

  // Match accessible purpose, not CSS classes or the copy still being developed.
  const followupName = /follow[\s-]?up|longitudinal|patient.*visits/i;
  const followup = page.getByRole("region", { name: followupName })
    .or(page.getByRole("group", { name: followupName })).first();
  await expect(followup).toBeVisible();
  for (let patient = 1; patient <= 8; patient++) {
    await expect(followup).toContainText(new RegExp(`\\bP0${patient}\\b`));
  }
  // First occurrences support a coverage table, chips, or a list. D7 and Day 7 are equivalent labels.
  await expect.poll(async () => {
    const text = await followup.innerText();
    return [...new Set([...text.matchAll(/\b(?:D|Day\s+)(\d+)\b/gi)].map(match => Number(match[1])))];
  }, { message: "The four displayed follow-up days are ordered D0, D1, D3, D7" }).toEqual([0, 1, 3, 7]);
  await expect(followup.getByText(/\b2\s+missing\s+visits?\b|\bmissing\s+visits?\s*[:·]?\s*2\b/i)).toBeVisible();

  // All observed visits are selected; absent visits must not become invented zero-valued samples.
  for (let patient = 1; patient <= 8; patient++) {
    for (const day of [0, 1, 3, 7]) {
      const name = `P0${patient}_D${day}`;
      const sample = page.getByRole("checkbox", { name, exact: true });
      if (name === "P03_D3" || name === "P07_D7") await expect(sample).toHaveCount(0);
      else await expect(sample).toBeChecked();
    }
  }

  // Accept either a dedicated follow-up confirmation or Prepare's main submit action.
  // Do not select "paired" in the test: confirmation must carry the detected patient design.
  const confirmation = followup.getByRole("button", { name: /confirm|use.*(?:follow[\s-]?up|paired)/i });
  const designResponse = page.waitForResponse(async response => {
    if (!/\/sessions\/[^/]+\/(?:design|join)$/.test(new URL(response.url()).pathname) || !response.ok()) return false;
    const body = await response.json().catch(() => null);
    return Boolean((body?.design ?? body)?.confirmed);
  });
  await Promise.all([
    designResponse,
    (async () => {
      if (await confirmation.isVisible()) await confirmation.click();
      await page.getByRole("button", { name: /prepare and check|confirm.*prepare/i }).click();
    })(),
  ]);
  const response = await designResponse;
  const body = await response.json();
  expect(body.design ?? body).toMatchObject({ type: "paired", confirmed: true });
  await expect(page.getByRole("heading", { name: /quality check/i })).toBeVisible();
});
