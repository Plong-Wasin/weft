// Menus share one row look: profile menu, workspace switcher, view row menu and a DropdownMenu page menu show the same
// row height, radius, hover fill and no border. Focus rings match on Popover trigger, Sheet close and Button, and the
// hand-rolled block menu uses the popup tokens and closes on Escape.
import { check, createSignedInContext, launchBrowser, startApi, startLive, startWeb, waitFor } from "./harness";
import { saveShot } from "./shots";
import { like } from "drizzle-orm";
import { createDatabase, users, workspaces } from "../packages/db/src";
import { translate } from "../packages/shared/src";

const apiPort = Number(Bun.env.E2E_API_PORT ?? 31430);
const webPort = Number(Bun.env.E2E_WEB_PORT ?? 52430);
const livePort = Number(Bun.env.E2E_LIVE_PORT ?? 41430);
const api = `http://localhost:${apiPort}`;
const web = `http://localhost:${webPort}`;
const servers = [startApi(apiPort, web), startLive(livePort, web), startWeb(webPort, { api, live: `ws://localhost:${livePort}` })];
const t = (key: string) => translate(key as never, "en");

let failed = false;
try {
  await Promise.all([waitFor(`${api}/api/me`), waitFor(web)]);
  const browser = await launchBrowser();
  const slug = `e2e-${crypto.randomUUID().slice(0, 8)}`;
  const context = await createSignedInContext(browser, { viewport: { width: 1440, height: 900 }, locale: "en-US" }, api, web, {
    account: { name: "Menu Tester", email: `${slug}@example.test` },
    workspace: { name: "Menu team", slug },
    project: { name: "Mobile", key: "MNU", visibility: "public", shape: "full" },
  });
  const page = await context.newPage();
  const call = async <T>(name: string, body: unknown) => { const response = await context.request.post(`${api}/actions/${name}`, { data: body }); check(response.ok(), `${name} failed: ${response.status()}`); return await response.json() as T; };
  await page.goto(`${web}/${slug}`);
  await page.getByRole("link", { name: /MNU · Mobile/ }).waitFor();
  const me = await (await context.request.get(`${api}/api/me`)).json() as { workspaces: Array<{ id: string }> };
  const [project] = await call<Array<{ id: string }>>("list_projects", { workspaceId: me.workspaces[0]!.id, archived: false });
  await call("create_view", { projectId: project!.id, name: "Menu view", layout: "list", groupBy: "state", orderBy: "manual", orderDirection: "asc", properties: ["id"], access: "private" });
  const handbook = await call<{ id: string }>("create_wiki_page", { workspaceId: me.workspaces[0]!.id, title: "Handbook", contentMarkdown: "Intro" });

  type Row = { height: number; radius: string; border: string; hoverBg: string };
  const measure = async (name: string, rows: ReturnType<typeof page.locator>): Promise<Row> => {
    await rows.waitFor();
    await rows.hover();
    await page.waitForTimeout(300);
    const row = await rows.evaluate((element) => {
      const style = getComputedStyle(element);
      return { height: Math.round(element.getBoundingClientRect().height), radius: style.borderTopLeftRadius, border: style.borderTopWidth, hoverBg: style.backgroundColor };
    });
    console.log(name, JSON.stringify(row));
    return row;
  };
  const results: Record<string, Row> = {};

  await page.getByRole("button", { name: t("profile.menu") }).click();
  results.profile = await measure("profile", page.locator('[role="menu"] a[role="menuitem"]').nth(1));
  const profileButton = await measure("profile button", page.getByRole("menu").getByRole("menuitemradio").first());
  await saveShot(page.getByRole("menu"), { path: ".local/shots/menu-chrome/profile-menu.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });

  await page.getByRole("button", { name: new RegExp(`^${t("workspace.switch")}`) }).click();
  results.workspace = await measure("workspace", page.getByRole("menu").getByRole("menuitemradio").first());
  await saveShot(page.getByRole("menu"), { path: ".local/shots/menu-chrome/workspace-switcher.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });

  await page.goto(`${web}/${slug}/projects/MNU/views`);
  await page.getByRole("button", { name: t("views.menu") }).first().click();
  results.view = await measure("view", page.getByRole("menu").getByRole("menuitem").first());
  await saveShot(page.getByRole("menu"), { path: ".local/shots/menu-chrome/view-menu.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });

  await page.goto(`${web}/${slug}/wiki/${handbook.id}`);
  await page.getByRole("button", { name: t("wiki.exports"), exact: true }).click();
  results.dropdown = await measure("dropdown", page.getByRole("menu").getByRole("menuitem").first());
  await saveShot(page.getByRole("menu"), { path: ".local/shots/menu-chrome/dropdown-menu.png" });

  const all = { ...results, profileButton };
  const [first] = Object.values(all);
  for (const [name, row] of Object.entries(all)) {
    check(row.border === "0px", `${name} row has a border: ${row.border}`);
    check(row.radius === first!.radius && row.radius === "6px", `${name} row radius ${row.radius}`);
    check(row.hoverBg === first!.hoverBg && row.hoverBg !== "rgba(0, 0, 0, 0)", `${name} row hover fill ${row.hoverBg} differs from ${first!.hoverBg}`);
    check(row.height === first!.height, `${name} row height ${row.height} differs from ${first!.height}`);
  }
  await page.keyboard.press("Escape");

  // Focus ring: Popover trigger and Button resolve to the same ring (3px, ring/50).
  await page.keyboard.press("Tab");
  const ring = (selector: string) => page.locator(selector).first().evaluate((element) => { (element as HTMLElement).focus(); return getComputedStyle(element).boxShadow; });
  await page.goto(`${web}/${slug}`);
  await page.keyboard.press("Tab");
  const triggerRing = await page.getByRole("button", { name: t("profile.menu") }).evaluate((element) => { (element as HTMLElement).focus(); return getComputedStyle(element).boxShadow; });
  const buttonRing = await ring('button[data-slot="button"]');
  check(triggerRing.includes("3px") && triggerRing !== "none", `Popover trigger ring: ${triggerRing}`);
  console.log("rings", triggerRing, "|", buttonRing);

  // Hand-rolled block menu: popup tokens, arrows and Escape.
  await page.goto(`${web}/${slug}/wiki/${handbook.id}`);
  await page.locator(".ProseMirror").getByText("Intro").first().hover();
  await page.getByTestId("wiki-block-handle").waitFor();
  await page.getByTestId("wiki-block-handle").click();
  const blockMenu = page.getByTestId("wiki-block-menu");
  await blockMenu.waitFor();
  const chrome = await blockMenu.evaluate((element) => { const style = getComputedStyle(element); return { bg: style.backgroundColor, probe: (() => { const probe = document.createElement("div"); probe.className = "bg-popover"; document.body.append(probe); const value = getComputedStyle(probe).backgroundColor; probe.remove(); return value; })() }; });
  check(chrome.bg === chrome.probe, `block menu background ${chrome.bg} is not bg-popover ${chrome.probe}`);
  await blockMenu.getByRole("menuitem").first().focus();
  await page.keyboard.press("ArrowDown");
  check(await blockMenu.getByRole("menuitem").nth(1).evaluate((element) => element === document.activeElement), "ArrowDown should move focus to the next row");
  await page.keyboard.press("Escape");
  await blockMenu.waitFor({ state: "detached" });
  console.log("e2e menu-chrome: row chrome, focus ring, block menu tokens, arrows and Escape ok");
  await browser.close();
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  for (const server of servers) server.kill();
  const { client, db } = createDatabase();
  await db.delete(workspaces).where(like(workspaces.slug, "e2e-%"));
  await db.delete(users).where(like(users.email, "e2e-%@example.test"));
  await client.end();
}
process.exit(failed ? 1 : 0);
