// Whole-app review fixture: every main screen with very long names, many assignees and labels and 230 work items.
// It checks that no control's content runs out of its own box and that no screen scrolls sideways, then captures
// each screen. By default it covers three configurations; FINAL_REVIEW_FULL=1 covers 1440x900, 820x1180, 844x390 and
// 390x844 in light and dark, English and Thai, and E2E_SHOTS=1 writes the screenshots to FINAL_REVIEW_SHOTS_DIR
// (default .local/shots/shadcn-finish-05).
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { eq } from "drizzle-orm";
import { createDatabase, projectMembers, users, workspaceMembers } from "../packages/db/src";
import { launchBrowser, newContext, startApi, startWeb, waitFor } from "./harness";
import { controlOverflowDefects } from "./control-overflow";
import { screenDefects } from "./screen-checks";
import { settle } from "./settle";
import { saveShot } from "./shots";
import { WeftClient } from "../tools/visual/weft-client";

const apiPort = Number(Bun.env.E2E_API_PORT ?? 33160);
const webPort = Number(Bun.env.E2E_WEB_PORT ?? 35160);
const api = `http://localhost:${apiPort}`;
const web = `http://localhost:${webPort}`;
const shots = Bun.env.FINAL_REVIEW_SHOTS_DIR ?? join(import.meta.dir, "..", ".local", "shots", "shadcn-finish-05");
const full = Bun.env.FINAL_REVIEW_FULL === "1";
const servers = [
  startApi(apiPort, web, { env: { ...Bun.env, WEFT_AI_ENABLED: "true", OPENAI_API_KEY: "sk-e2e-placeholder-no-call" } }),
  startWeb(webPort, { api }),
];

const longThai = "ตรวจสอบการตั้งค่าการแจ้งเตือนและกำหนดเวลาสำหรับสมาชิกทุกคนในเวิร์กโฟลว์ก่อนเผยแพร่แผนการเปิดตัวระบบใหม่ให้ลูกค้าทั้งหมด";
const longEnglish = "Reconcile the quarterly infrastructure cost allocation across every business unit before the board review";
const unbroken = "thailandpostmart-wiki-synchronisation-and-notification-delivery-agent-for-production-environments";
const url = `https://example.test/${"longsegment".repeat(10)}`;
const trim = (text: string, length: number) => text.slice(0, length);

type Config = { width: number; height: number; touch: boolean; theme: "light" | "dark"; locale: "en" | "th" };
const sizes = [
  { width: 1440, height: 900, touch: false }, { width: 820, height: 1180, touch: true },
  { width: 844, height: 390, touch: true }, { width: 390, height: 844, touch: true },
];
const configs: Config[] = full
  ? sizes.flatMap((size) => (["light", "dark"] as const).flatMap((theme) => (["en", "th"] as const).map((locale) => ({ ...size, theme, locale }))))
  : [
    { ...sizes[0]!, theme: "light", locale: "en" },
    { ...sizes[3]!, theme: "dark", locale: "th" },
    { ...sizes[2]!, theme: "light", locale: "en" },
  ];

const only = Bun.env.FINAL_REVIEW_ONLY?.split(",");
const failures: string[] = [];
let accountEmail = "";
let reviewed = 0;
const { client: sql, db } = createDatabase();

async function seed(client: WeftClient, slug: string) {
  await client.signUp(`Wasin Phungwigrai-Chaiyaphrueksawan ${longEnglish.slice(0, 20)}`, `${slug}@example.test`, "a-secure-password");
  accountEmail = `${slug}@example.test`;
  const workspace = await client.action("create_workspace", { name: trim(`${longEnglish} ${longThai}`, 80), slug });
  const me = await (await fetch(`${api}/api/me`, { headers: { cookie: client.cookies().map(({ name, value }) => `${name}=${value}`).join("; ") } })).json() as { user: { id: string } };
  const project = await client.action("create_project", { workspaceId: workspace.id, name: trim(longEnglish, 80), key: "REF", visibility: "public" });
  const second = await client.action("create_project", { workspaceId: workspace.id, name: trim(longThai, 80), key: "LNG", visibility: "public" });
  await client.action("create_project", { workspaceId: workspace.id, name: unbroken.slice(0, 60), key: "UNB", visibility: "public" });
  const projectId: string = project.id;

  // 40 members with long names and 6 agents, one named as in the review that found the defect.
  const members = Array.from({ length: 40 }, (_, index) => ({
    id: crypto.randomUUID(), name: `${index % 2 ? trim(longThai, 40) : trim(longEnglish, 46)} ${String(index + 1).padStart(2, "0")}`, email: `${slug}-m${index}@example.test`,
  }));
  await db.insert(users).values(members);
  await db.insert(workspaceMembers).values(members.map((member) => ({ workspaceId: workspace.id, userId: member.id, role: "Member" })));
  await db.insert(projectMembers).values(members.map((member) => ({ workspaceId: workspace.id, projectId, userId: member.id, role: "Member" })));
  const agentNames = ["thailandpostmart-wiki", unbroken, trim(longThai, 50), trim(longEnglish, 60), "Agent 5", "Agent 6"];
  const agentUserIds: string[] = [];
  for (const name of agentNames) {
    const agent = await client.action("create_agent", { workspaceId: workspace.id, name, instructions: "", model: "default" });
    await client.action("set_agent_access", { agentId: agent.id, userIds: [me.user.id, ...members.map(({ id }) => id)] });
    await client.action("set_agent_project_access", { agentId: agent.id, allProjects: true, projectIds: [] });
    agentUserIds.push(agent.userId ?? agent.id);
  }

  const states = await client.action<Array<{ id: string; group: string }>>("list_states", { projectId });
  const extraStates = [];
  for (const [index, group] of (["backlog", "unstarted", "started", "completed", "cancelled"] as const).entries()) {
    extraStates.push(await client.action<{ id: string }>("create_state", { projectId, group, name: trim(`${group} ${index % 2 ? longThai : longEnglish}`, 60), color: "#3b82f6" }));
  }
  const labels: Array<{ id: string }> = [];
  for (let index = 0; index < 40; index += 1) labels.push(await client.action("create_label", { projectId, name: trim(`${String(index + 1).padStart(2, "0")} ${index % 3 ? longEnglish : longThai}`, 60) }));
  const today = new Date().toISOString().slice(0, 10);
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const cycles: Array<{ id: string }> = [];
  for (const [index, name] of [longEnglish, longThai, unbroken, "Sprint 4", longEnglish + " two", longThai + " สอง"].entries()) {
    cycles.push(await client.action("create_cycle", { projectId, name: trim(name, 90), startDate: day(index === 0 ? -3 : 20 * index), endDate: day(index === 0 ? 10 : 20 * index + 10) }));
  }
  const modules: Array<{ id: string }> = [];
  for (const name of [longEnglish, longThai, unbroken, "Authentication", longEnglish + " two", longThai + " สอง"]) {
    modules.push(await client.action("create_module", { projectId, name: trim(name, 90), leadId: me.user.id, memberIds: members.slice(0, 12).map(({ id }) => id) }));
  }

  // 230 work items: the first four carry everything long and many; the rest are plain rows that make the list long.
  const everyone = [...agentUserIds, ...members.slice(0, 6).map(({ id }) => id)];
  const titles = [longThai, longEnglish, `${longEnglish} ${url}`, unbroken];
  const items: Array<{ id: string; displayId: string }> = [];
  for (const [index, title] of titles.entries()) {
    items.push(await client.action("create_work_item", {
      projectId, title, stateId: extraStates[index % 5]!.id, priority: (["urgent", "high", "medium", "low"] as const)[index],
      assigneeIds: index === 0 ? everyone : index === 1 ? [agentUserIds[0]!] : index === 2 ? [agentUserIds[1]!, me.user.id] : [agentUserIds[2]!],
      labelIds: labels.slice(0, index === 3 ? 2 : 14).map(({ id }) => id), startDate: today, dueDate: day(5),
      descriptionMarkdown: `${longEnglish}\n\n${longThai}\n\n${url}\n\n${"A very long paragraph about the rollout plan. ".repeat(40)}`,
    }));
  }
  for (let start = 4; start < 230; start += 13) {
    const batch = await Promise.all(Array.from({ length: Math.min(13, 230 - start) }, (_, offset) => client.action<{ id: string; displayId: string }>("create_work_item", {
      projectId, title: start + offset === 9 ? `Item ${start + offset + 1} ${url}` : `Item ${start + offset + 1} ${start % 3 ? "" : trim(longEnglish, 70)}`,
      stateId: states[(start + offset) % states.length]!.id,
    })));
    items.push(...batch);
  }
  await client.action("add_cycle_items", { cycleId: cycles[0]!.id, workItemIds: items.slice(0, 40).map(({ id }) => id) });
  await client.action("add_module_items", { moduleId: modules[0]!.id, workItemIds: items.slice(0, 40).map(({ id }) => id) });
  await client.action("add_module_items", { moduleId: modules[1]!.id, workItemIds: [items[0]!.id] });
  await client.action("create_comment", { workItemId: items[0]!.id, bodyMarkdown: `${longEnglish} ${longThai} ${url}` });
  const archived = await client.action<{ id: string }>("create_work_item", { projectId, title: `${longEnglish} ${longThai}`, stateId: extraStates[3]!.id });
  await client.action("archive_work_item", { workItemId: archived.id });
  const views: Array<{ id: string }> = [];
  for (const name of [longEnglish, longThai, unbroken]) views.push(await client.action("create_view", { projectId, name: trim(name, 90), description: longEnglish, query: "priority = high", layout: "list" }));
  for (const title of [longThai, longEnglish, unbroken]) await client.action("submit_intake_item", { projectId, title: trim(title, 120) });
  const pages: Array<{ id: string }> = [];
  for (const title of [longEnglish, longThai, unbroken]) pages.push(await client.action("create_wiki_page", { workspaceId: workspace.id, projectId, title: trim(title, 120) }));
  await client.action("create_work_item", { projectId: second.id, title: longThai });
  return { items, cycleId: cycles[0]!.id, moduleId: modules[0]!.id, viewId: views[0]!.id, pageId: pages[0]!.id };
}

/** The primary button's label stays readable (contrast 4.5:1) while the pointer is over it. */
async function primaryHoverDefects(page: Page, label: string): Promise<string[]> {
  const button = page.locator("form button[type=submit]:not([disabled]), form button:not([type]):not([disabled])").last();
  if (!(await button.isVisible().catch(() => false))) return [`${label} primary-hover: no submit button on the auth screen`];
  // A touch configuration has no hover (Tailwind wraps hover: in @media (hover: hover)); the desktop configurations measure it.
  if (!(await page.evaluate(() => matchMedia("(hover: hover)").matches))) return [];
  await button.hover();
  const ratio = await button.evaluate(async (el) => {
    // transition-colors runs 150ms: read the colours once the hover state has settled.
    await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    // A 1x1 canvas turns any CSS colour (oklch, color-mix, alpha) into sRGB; the button's background is laid over the page's.
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (layers: string[]) => { context.clearRect(0, 0, 1, 1); for (const layer of layers) { context.fillStyle = layer; context.fillRect(0, 0, 1, 1); } return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const style = getComputedStyle(el);
    const behind = getComputedStyle(document.body).backgroundColor;
    const background = paint([behind, style.backgroundColor]);
    const text = paint([`rgb(${background.join(",")})`, style.color]);
    const luminance = ([r, g, b]: number[]) => [r, g, b].map((v) => { const c = v! / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
    const [light, dark] = [luminance(background), luminance(text)].sort((a, b) => b - a);
    return (light! + 0.05) / (dark! + 0.05);
  });
  await page.mouse.move(0, 0);
  return ratio < 4.5 ? [`${label} primary-hover: label contrast ${ratio.toFixed(2)}:1 while hovered`] : [];
}

type Screen = { name: string; path: string; ready?: (page: Page) => Locator; guest?: boolean; pickers?: boolean };

// Popover panels carry data-popover-panel; dropdown menus (Base UI) render role="menu"; the editor link form is form.link-dialog.
const panelSelector = '[data-popover-panel], [role="menu"], form.link-dialog';

async function openPickers(page: Page, label: string, scope: string) {
  const triggers = page.locator(`${scope} [aria-haspopup]`);
  const count = Math.min(await triggers.count(), 10);
  for (let index = 0; index < count; index += 1) {
    const trigger = triggers.nth(index);
    if (!(await trigger.isVisible())) continue;
    const name = (await trigger.getAttribute("aria-label")) ?? `trigger ${index}`;
    await trigger.scrollIntoViewIfNeeded();
    // An empty row property stays invisible and inert until its row is hovered: reach it the way a pointer user does.
    const center = await trigger.boundingBox();
    if (center) await page.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
    // A tool the screen keeps inert on purpose (the phone editor toolbar until the editor has focus) is not a defect.
    if (await trigger.evaluate((el) => getComputedStyle(el).pointerEvents === "none")) continue;
    try { await trigger.click({ timeout: 4000 }); } catch (error) {
      const hit = await trigger.evaluate((el) => { const box = el.getBoundingClientRect(); const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return `box ${Math.round(box.width)}x${Math.round(box.height)} at ${Math.round(box.x)},${Math.round(box.y)}; hit ${top?.tagName.toLowerCase()}.${String(top?.className).slice(0, 80)}`; }).catch(() => "detached");
      failures.push(`${label} picker ${name} cannot be clicked: ${hit}`); continue;
    }
    const panel = page.locator(panelSelector).last();
    try {
      await panel.waitFor({ timeout: 2000 });
      const box = await panel.boundingBox();
      const viewport = page.viewportSize()!;
      if (box && (box.x < -1 || box.x + box.width > viewport.width + 1)) failures.push(`${label} picker ${name}: panel crosses the viewport ${JSON.stringify(box)}`);
      failures.push(...(await controlOverflowDefects(page, `${label} picker ${name}`, panelSelector)));
    } catch (error) { failures.push(`${label} picker ${name}: ${String(error).split("\n")[0]}`); }
    await page.keyboard.press("Escape");
    await page.locator(panelSelector).first().waitFor({ state: "hidden", timeout: 2000 }).catch(() => undefined);
  }
}

try {
  await Promise.all([waitFor(`${api}/api/me`), waitFor(web)]);
  await mkdir(shots, { recursive: true });
  const slug = `final-${crypto.randomUUID().slice(0, 8)}`;
  const client = new WeftClient(api, web);
  const fixture = await seed(client, slug);
  const base = `/${slug}`;
  const project = `${base}/projects/REF`;
  const issues = `${project}/issues`;
  const first = fixture.items[0]!.displayId;
  const settings = `${base}/settings`;
  const rows = (selector: string) => (page: Page) => page.locator(selector);
  const screens: Screen[] = [
    { name: "auth", path: "/", guest: true, ready: (page) => page.getByRole("textbox", { name: /email|อีเมล/i }) },
    { name: "home", path: base, ready: rows("[data-project-row]") },
    { name: "projects", path: `${base}/projects`, ready: rows("[data-project-row]") },
    { name: "list", path: `${issues}?layout=list`, ready: rows("[data-list-row]"), pickers: true },
    { name: "board", path: `${issues}?layout=board`, ready: rows('[data-testid^="card-"]') },
    { name: "spreadsheet", path: `${issues}?layout=spreadsheet`, ready: rows("tbody tr") },
    { name: "calendar", path: `${issues}?layout=calendar`, ready: rows('[data-testid="calendar-layout"]') },
    { name: "gantt", path: `${issues}?layout=gantt`, ready: rows('[data-testid^="gantt-row-"]') },
    { name: "detail", path: `${base}/browse/${first}`, ready: rows("h1"), pickers: true },
    { name: "peek", path: `${issues}?layout=list&peek=${first}`, ready: (page) => page.getByRole("dialog").locator("h2"), pickers: true },
    { name: "cycles", path: `${project}/cycles`, ready: rows("main h1, main h2") },
    { name: "cycle-detail", path: `${project}/cycles/${fixture.cycleId}`, ready: rows("main h1, main h2") },
    { name: "modules", path: `${project}/modules`, ready: rows('[data-testid^="module-row-"]') },
    { name: "module-detail", path: `${project}/modules/${fixture.moduleId}`, ready: rows("main h1, main h2"), pickers: true },
    { name: "views", path: `${project}/views`, ready: rows('[data-testid^="view-row-"]') },
    { name: "view-detail", path: `${project}/views/${fixture.viewId}`, ready: rows("main h1, main h2") },
    { name: "pages", path: `${project}/pages`, ready: rows("main h1, main h2") },
    { name: "wiki", path: `${base}/wiki/${fixture.pageId}`, ready: rows("main h1, main h2") },
    { name: "archives", path: `${project}/archives`, ready: rows("main h1, main h2") },
    { name: "intake", path: `${project}/intake`, ready: rows('[data-testid="intake-open-count"]') },
    { name: "workspace-views", path: `${base}/workspace-views/all-issues`, ready: rows("main h1, main h2") },
    { name: "active-cycles", path: `${base}/active-cycles`, ready: rows("main h1, main h2") },
    { name: "notifications", path: `${base}/notifications`, ready: rows("main h1, main h2") },
    { name: "analytics-overview", path: `${base}/analytics/overview`, ready: rows("main h1, main h2") },
    { name: "analytics-work-items", path: `${base}/analytics/work-items`, ready: rows("main h1, main h2") },
    { name: "ai", path: `${base}/ai`, ready: (page) => page.getByRole("textbox").first() },
    { name: "settings", path: settings, ready: rows("main h1, main h2") },
    { name: "settings-members", path: `${settings}/members`, ready: rows("main h1, main h2") },
    { name: "settings-agents", path: `${settings}/agents`, ready: rows("main h1, main h2") },
    { name: "settings-skills", path: `${settings}/skills`, ready: rows("main h1, main h2") },
    { name: "settings-runtimes", path: `${settings}/runtimes`, ready: rows("main h1, main h2") },
    { name: "settings-api-tokens", path: `${settings}/api-tokens`, ready: rows("main h1, main h2") },
    { name: "settings-usage", path: `${settings}/usage`, ready: rows("main h1, main h2") },
    { name: "settings-webhooks", path: `${settings}/webhooks`, ready: rows("main h1, main h2") },
    { name: "settings-project", path: `${settings}/projects/REF`, ready: rows("main h1, main h2") },
    { name: "settings-project-members", path: `${settings}/projects/REF/members`, ready: rows("main h1, main h2") },
    { name: "settings-project-states", path: `${settings}/projects/REF/states`, ready: rows("main h1, main h2") },
    { name: "settings-project-labels", path: `${settings}/projects/REF/labels`, ready: rows("main h1, main h2") },
    { name: "settings-project-estimates", path: `${settings}/projects/REF/estimates`, ready: rows("main h1, main h2") },
    { name: "settings-project-features", path: `${settings}/projects/REF/features`, ready: rows("main h1, main h2") },
    { name: "account-preferences", path: "/account/preferences", ready: rows("h1, h2") },
  ];

  const browser = await launchBrowser();
  try {
    for (const config of configs) {
      const { width, height, touch, theme, locale } = config;
      const context = await newContext(browser, {
        viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch, reducedMotion: "reduce",
        locale: locale === "th" ? "th-TH" : "en-US", timezoneId: "UTC",
      });
      await context.addInitScript(`localStorage.setItem("weft.locale","${locale}");localStorage.setItem("weft.theme","${theme}")`);
      // The account language wins over the stored one once signed in, so the Thai configurations set it on the account.
      await db.update(users).set({ locale }).where(eq(users.email, accountEmail));
      const page = await context.newPage();
      for (const screen of screens) {
        if (only && !only.includes(screen.name)) continue;
        reviewed += 1;
        const label = `${screen.name}-${width}x${height}-${theme}-${locale}`;
        await context.clearCookies();
        if (!screen.guest) await context.addCookies(client.cookies().map((cookie) => ({ ...cookie, domain: "localhost", path: "/" })));
        const before = failures.length;
        try {
          await page.goto(`${web}${screen.path}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
          await settle(page, ...(screen.ready ? [screen.ready(page)] : []));
          const sideways = await page.evaluate(() => {
            const main = document.querySelector("main");
            const wide = main ? Math.max(0, main.scrollWidth - main.clientWidth) : 0;
            const edge = main?.getBoundingClientRect().right ?? 0;
            // Elements that stick out of main, the furthest first, to name what causes the scroll.
            const culprits = !main || !wide ? [] : [...main.querySelectorAll<HTMLElement>("*")].filter((el) => {
              const rect = el.getBoundingClientRect();
              if (rect.right <= edge + 1 || rect.width === 0) return false;
              for (let up = el.parentElement; up && up !== main; up = up.parentElement) if (getComputedStyle(up).overflowX !== "visible") return false;
              return true;
            }).sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right).slice(0, 3).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}[${(el.textContent ?? "").trim().slice(0, 30)}]`);
            return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, main: wide, culprits };
          });
          if (sideways.page > 0 || sideways.main > 0) failures.push(`${label} scrolls sideways: ${JSON.stringify(sideways)}`);
          if (await page.getByText(/not found|ไม่พบ/i).first().isVisible().catch(() => false) && screen.name !== "auth") failures.push(`${label} shows a not-found screen`);
          failures.push(...await screenDefects(page, label, { signedIn: !screen.guest }));
          // The language under test must be the language on screen: a signed-in account's own language wins over the stored one.
          const shown = await page.evaluate(() => document.documentElement.lang);
          if (shown !== locale) failures.push(`${label} shows language "${shown}", expected "${locale}"`);
          if (screen.name === "auth") failures.push(...await primaryHoverDefects(page, label));
          failures.push(...await controlOverflowDefects(page, label));
          if (screen.pickers) await openPickers(page, label, screen.name === "peek" ? '[role="dialog"]' : "main");
        } catch (error) {
          failures.push(`${label}: ${String(error).split("\n")[0]}`);
        }
        await saveShot(page, { path: join(shots, `${label}.png`), fullPage: false, timeout: 8000 }, { failed: failures.length !== before });
      }
      console.log(`final ui review: ${screens.length} screens at ${width}x${height} ${theme} ${locale}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  const unknown = (only ?? []).filter((name) => !screens.some((screen) => screen.name === name));
  if (unknown.length) throw new Error(`FINAL_REVIEW_ONLY names no screen: ${unknown.join(", ")}`);
  if (reviewed === 0) throw new Error(`no screen was reviewed: FINAL_REVIEW_ONLY=${Bun.env.FINAL_REVIEW_ONLY ?? ""} matches none of ${screens.map(({ name }) => name).join(", ")}`);
  if (failures.length) throw new Error(`${failures.length} defects:\n${failures.slice(0, 80).join("\n")}`);
  console.log(`final ui review passed: ${configs.length} configurations, ${screens.length} screens`);
} finally {
  await sql.end();
  for (const server of servers) server.kill();
  await Promise.all(servers.map((server) => server.exited));
}
