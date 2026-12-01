import { expect, test } from "@playwright/test";

// The follow-up pages on a phone, in demo mode (Example Cedar, STD001): none scrolls sideways at 390 px; the study's
// wide tables (coverage matrix, study dataset versions) scroll inside their own focusable region instead.
const slow = { timeout: 60_000 };
const pages = ["/admin/studies/STD001", "/admin/receive?client=example-cedar", "/admin/patients/SYN-001?client=example-cedar",
  "/admin/clients/example-cedar/clinical"];

test("the follow-up pages fit a 390 px phone; the study's wide tables scroll in their own box", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/sign-in");
  await page.getByRole("button", { name: "Enter example workspace" }).click();
  await expect(page).toHaveURL(/\/admin\/pipeline$/, slow);
  for (const path of pages) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible(slow);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
  }
  await page.goto("/admin/studies/STD001");
  for (const name of ["Coverage (scrolls)", "STD001 study dataset versions (scrolls)"]) {
    const region = page.getByRole("region", { name });
    await expect(region).toBeVisible(slow);
    expect(await region.evaluate(box => box.scrollWidth > box.clientWidth), name).toBe(true);
  }
});
