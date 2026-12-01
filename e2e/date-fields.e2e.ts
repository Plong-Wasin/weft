// Browser flow: the settings and Cycle date fields use the shared DatePicker (no native date input), and its trigger behaves like a Select trigger.
// Run with `bun e2e/run-all.ts date-fields`.
import { check, createSignedInContext, launchBrowser, startApi, startWeb, waitFor } from "./harness";
import { controlAppearance } from "./control-appearance";
import { clearDate, pickDate } from "./pick-date";
import { translate } from "../packages/shared/src";
import { saveShot } from "./shots";

const apiPort = Number(Bun.env.E2E_API_PORT ?? 31430);
const webPort = Number(Bun.env.E2E_WEB_PORT ?? 52430);
const api = `http://localhost:${apiPort}`;
const web = `http://localhost:${webPort}`;
const servers = [startApi(apiPort, web), startWeb(webPort, { api })];

let failed = false;
try {
  await Promise.all([waitFor(`${api}/api/me`), waitFor(web)]);
  const browser = await launchBrowser();
  const slug = `e2e-${crypto.randomUUID().slice(0, 8)}`;
  const context = await createSignedInContext(browser, { viewport: { width: 1440, height: 900 } }, api, web, {
    account: { name: "Date Tester", email: `${slug}@example.test` },
    workspace: { name: "Date team", slug },
    project: { name: "Mobile", key: "DTF", visibility: "public", shape: "full" },
  });
  const page = await context.newPage();
  const noNative = async (where: string) => check(await page.locator('input[type="date"]').count() === 0, `${where}: a native date input is still rendered`);
  const shown = (label: string) => page.getByRole("button", { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`) });
  const day = (offset: number) => { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };

  // Usage: pick From and To, then clear one.
  await page.goto(`${web}/${slug}/settings/usage`);
  await page.getByRole("heading", { name: translate("usage.title"), exact: true }).waitFor();
  await noNative("usage");
  await pickDate(page, translate("usage.from"), day(-20));
  await pickDate(page, translate("usage.to"), day(-3));
  check(await shown(translate("usage.from")).getAttribute("aria-label") !== null && (await shown(translate("usage.from")).locator("[data-date-value]").getAttribute("data-date-value")) === day(-20), "usage From was not picked");
  check((await shown(translate("usage.to")).locator("[data-date-value]").getAttribute("data-date-value")) === day(-3), "usage To was not picked");
  await clearDate(page, translate("usage.to"));
  check((await shown(translate("usage.to")).locator("[data-date-value]").getAttribute("data-date-value")) === "", "usage To was not cleared");

  // Audit log filter: min/max keep the range ordered; pick and clear.
  await page.goto(`${web}/${slug}/settings/audit`);
  await page.getByRole("heading", { name: translate("account.auditTitle"), exact: true }).waitFor();
  await noNative("audit");
  await pickDate(page, translate("account.filterFrom"), day(-10));
  await pickDate(page, translate("account.filterTo"), day(-2));
  await shown(translate("account.filterTo")).click();
  check(await page.locator(`[data-date="${day(-12)}"]`).getAttribute("aria-disabled") === "true" || await page.locator(`[data-date="${day(-12)}"]`).count() === 0, "audit To allows a day before From");
  await page.keyboard.press("Escape");
  await page.locator("[data-date-picker]").waitFor({ state: "detached" });
  await clearDate(page, translate("account.filterFrom"));
  check((await shown(translate("account.filterFrom")).locator("[data-date-value]").getAttribute("data-date-value")) === "", "audit From was not cleared");

  // Recurrence end date: pick, save, reopen and see it kept, then clear.
  await page.goto(`${web}/${slug}/settings/projects/DTF/recurrences`);
  await page.getByRole("button", { name: translate("recurrences.create") }).click();
  await noNative("recurrences");
  await page.getByLabel(translate("recurrences.name")).fill("Weekly report");
  await page.getByLabel(translate("workItems.titleField")).fill("Generated report");
  await pickDate(page, translate("recurrences.endDate"), day(30));
  await page.getByRole("button", { name: translate("recurrences.save") }).click();
  await page.getByRole("status").getByText(translate("recurrences.saved")).waitFor();
  await page.getByRole("listitem").filter({ hasText: "Weekly report" }).getByRole("button", { name: translate("agents.edit") }).click();
  check((await shown(translate("recurrences.endDate")).locator("[data-date-value]").getAttribute("data-date-value")) === day(30), "recurrence end date was not saved");
  await clearDate(page, translate("recurrences.endDate"));
  await page.getByRole("button", { name: translate("recurrences.save") }).click();
  await page.getByRole("status").getByText(translate("recurrences.saved")).waitFor();

  // Cycle dialog: dates are required; picking both saves.
  await page.goto(`${web}/${slug}/projects/DTF/cycles`);
  await page.getByRole("button", { name: translate("cycles.new"), exact: true }).click();
  const dialog = page.getByRole("dialog", { name: translate("cycles.newTitle") });
  await noNative("cycles");
  await dialog.getByLabel(translate("cycles.name")).fill("Sprint 1");
  await dialog.getByRole("button", { name: translate("cycles.create"), exact: true }).click();
  check(await dialog.isVisible(), "cycle saved without dates");
  check(await dialog.locator("input:invalid").count() >= 1, "cycle dates are not validated as required");
  await pickDate(page, translate("cycles.start"), day(1));
  await pickDate(page, translate("cycles.end"), day(14));
  await dialog.getByRole("button", { name: translate("cycles.create"), exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText("Sprint 1").first().waitFor();

  // Keyboard: arrows move the focused day, Escape closes. Hover and focus look like a Select trigger.
  await page.goto(`${web}/${slug}/settings/usage`);
  const trigger = shown(translate("usage.from"));
  await trigger.waitFor();
  const idle = await controlAppearance(trigger);
  await trigger.hover();
  await page.waitForTimeout(400); // the border colour transitions
  const hovered = await controlAppearance(trigger);
  const muted = await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--muted-foreground)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; });
  check(hovered.borderColor === muted, `hover border should be --muted-foreground (${muted}), got ${hovered.borderColor}`);
  check(JSON.stringify(hovered.backgroundColor) === JSON.stringify(idle.backgroundColor), "hover must not change the DatePicker background");
  await page.mouse.move(0, 0);
  await trigger.focus();
  await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
  await page.waitForTimeout(400); // the ring transitions in
  const ring = await controlAppearance(trigger);
  check(ring.rings.length > 0, "keyboard focus shows no ring on the DatePicker trigger");
  await saveShot(page, { path: ".local/shots/ui-04/date-field-focus.png" });
  await page.keyboard.press("Enter");
  const panel = page.locator("[data-date-picker]");
  await panel.waitFor();
  await saveShot(page, { path: ".local/shots/ui-04/date-field-open.png" });
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await trigger.click();
  await panel.locator("[data-date][tabindex='0']").focus();
  const before = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.date);
  await page.keyboard.press("ArrowRight");
  const after = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.date);
  check(!!before && !!after && after > before, `ArrowRight did not move the focused day (${before} -> ${after})`);
  await page.keyboard.press("PageDown");
  check((await page.evaluate(() => (document.activeElement as HTMLElement).dataset.date))!.slice(0, 7) > after!.slice(0, 7), "PageDown did not move to the next month");
  console.log("date-fields e2e passed");
  await browser.close();
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  for (const server of servers) server.kill();
}
process.exit(failed ? 1 : 0);
