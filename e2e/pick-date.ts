import type { Page } from "playwright";
import { translate } from "../packages/shared/src";

/** Opens the DatePicker whose label is `label`, walks the calendar to `day` (YYYY-MM-DD) and clicks it. */
export async function pickDate(page: Page, label: string, day: string) {
  await page.getByRole("button", { name: `${label}:`, exact: false }).first().click();
  const panel = page.locator("[data-date-picker]");
  await panel.waitFor();
  for (let step = 0; step < 240 && await panel.locator(`[data-date="${day}"]`).count() === 0; step++) {
    const month = await panel.locator("[data-month]").getAttribute("data-month");
    await panel.getByRole("button", { name: translate(month! < day.slice(0, 7) ? "datePicker.nextMonth" : "datePicker.previousMonth") }).click();
  }
  await panel.locator(`[data-date="${day}"]`).click();
  await panel.waitFor({ state: "detached" });
}

/** Opens the DatePicker and clears it with the "No date" quick pick. */
export async function clearDate(page: Page, label: string) {
  await page.getByRole("button", { name: `${label}:`, exact: false }).first().click();
  const panel = page.locator("[data-date-picker]");
  await panel.getByRole("button", { name: translate("datePicker.noDate"), exact: true }).click();
  await panel.waitFor({ state: "detached" });
}
