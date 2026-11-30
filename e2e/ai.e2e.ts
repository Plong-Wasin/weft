// Browser end-to-end flow: the AI page (recents, search, rename, delete, one Confirm for the proposed set, expiry, re-validation, convert to page).
// No model is needed: chats and Confirmation cards are seeded through the chat and confirmation stores.
// Run with `bun e2e/ai.e2e.ts` (needs the shared weft-postgres container; set DATABASE_URL to use your own database). Screenshots go to .local/visual/review/17-ai-page.
import { check, createSignedInContext, launchBrowser, startApi, startWeb, waitFor } from "./harness";
import { eq, like } from "drizzle-orm";
import { createDatabase, confirmations, users, workspaces } from "../packages/db/src";
import { createChatStore, createConfirmationStore, proposalResult } from "../packages/actions/src";
import { translate } from "../packages/shared/src";
import { reviewShots } from "../tools/visual/paths";
import { saveShot } from "./shots";
// AI is on only with a provider key: a placeholder keeps the AI surfaces shown here, and no model is called.
Bun.env.OPENAI_API_KEY ??= "sk-e2e-placeholder-no-call";

const apiPort = Number(Bun.env.E2E_API_PORT ?? 31177);
const webPort = Number(Bun.env.E2E_WEB_PORT ?? 52177);
const api = `http://localhost:${apiPort}`;
const web = `http://localhost:${webPort}`;
const shots = reviewShots("17-ai-page");
const modeShots = reviewShots("18-ai-chat-modes");
const servers = [
  startApi(apiPort, web),
  startWeb(webPort, { api }),
];

let failed = false;
const { client, db } = createDatabase();

try {
  await Promise.all([waitFor(`${api}/api/me`), waitFor(web)]);
  const browser = await launchBrowser();
  const slug = `e2e-${crypto.randomUUID().slice(0, 8)}`;
  const email = `${slug}@example.test`;
  const context = await createSignedInContext(browser, { viewport: { width: 1440, height: 900 } }, api, web, {
    account: { name: "AI Tester", email },
    workspace: { name: "E2E team", slug },
    project: { name: "Mobile", key: "MOB", visibility: "public", shape: "simple" },
  });
  const page = await context.newPage();
  const call = async <T>(name: string, body: unknown) => await (await page.request.post(`${api}/actions/${name}`, { data: body })).json() as T;

  await page.goto(`${web}/${slug}`);
  await page.getByRole("link", { name: /MOB · Mobile/ }).waitFor();
  const me = await (await page.request.get(`${api}/api/me`)).json() as { workspaces: Array<{ id: string; slug: string }> };
  const workspaceId = me.workspaces.find((item) => item.slug === slug)!.id;
  const project = await call<{ id: string }>("get_project", { workspaceId, key: "MOB" });
  const item = await call<{ id: string; title: string }>("create_work_item", { projectId: project.id, title: "Original title" });
  const [user] = await db.select().from(users).where(eq(users.email, email));
  const userId = user!.id;

  const chats = createChatStore(db);
  const proposals = createConfirmationStore(db);
  const seed = async (title: string, question: string, answer: string, proposed: Array<{ action: string; input: Record<string, unknown> }>) => {
    const chat = (await chats.upsertChat({ id: crypto.randomUUID(), workspaceId, userId, title }))!;
    await chats.saveMessage(chat.id, { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: question }] });
    const cards = [];
    for (const proposal of proposed) cards.push(await proposals.propose({ userId, workspaceId, chatId: chat.id, ...proposal }));
    await chats.saveMessage(chat.id, { id: crypto.randomUUID(), role: "assistant", parts: [
      { type: "tool-list_work_items", toolCallId: "t0", state: "output-available", input: {}, output: "[]" },
      ...cards.map((card, index) => ({ type: `tool-${card.action}`, toolCallId: `t${index + 1}`, state: "output-available", input: card.input, output: proposalResult(card) })),
      { type: "text", text: answer },
    ] });
    return { chat, cards };
  };
  const batch = await seed("Sprint summary", "Create two work items for the launch", "Planned two work items.\nReview them before they are created.", [
    { action: "create_work_item", input: { projectId: project.id, title: "Launch checklist" } },
    { action: "create_work_item", input: { projectId: project.id, title: "Launch announcement" } },
  ]);
  await seed("Release notes", "Draft release notes", "Release notes are ready.", []);
  await seed("Markdown answer", "Show formatting", "## Rollout plan\n\n- Ship the beta\n- Collect feedback", []);
  const stale = await seed("Rename candidate", "Rename the original item", "Proposed a rename.", [{ action: "update_work_item", input: { workItemId: item.id, title: "Renamed by AI" } }]);
  const expiring = await seed("Old proposal", "Do something old", "That was a while ago.", [{ action: "create_work_item", input: { projectId: project.id, title: "Should never exist" } }]);
  await db.update(confirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(confirmations.id, expiring.cards[0]!.id));

  // Sidebar: New chat, search, Recents.
  await page.goto(`${web}/${slug}/ai`);
  const sidebar = page.getByRole("navigation", { name: translate("shell.sidebar") });
  await sidebar.getByRole("link", { name: translate("ai.new") }).waitFor();
  const recents = sidebar.getByRole("navigation", { name: translate("ai.recents") });
  for (const title of ["Sprint summary", "Release notes", "Rename candidate", "Old proposal"]) await recents.getByRole("link", { name: title }).waitFor();
  await page.getByText(translate("ai.disclaimer")).waitFor();
  const composer = page.getByRole("textbox", { name: translate("ai.message") });
  await composer.waitFor();
  await composer.fill("กำลังเลือกคำ");
  const composingEvent = await composer.evaluate((element) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return { defaultPrevented: event.defaultPrevented, value: (element as HTMLTextAreaElement).value };
  });
  check(!composingEvent.defaultPrevented, "composing Enter was prevented");
  check(composingEvent.value === "กำลังเลือกคำ", "composing Enter changed the draft");
  check(await page.locator('[data-role="user"]').count() === 0, "composing Enter added a user message");
  // Safari's IME confirmation Enter can arrive with isComposing=false and keyCode=229.
  await composer.fill("ยังพิมพ์ข้อความอยู่");
  await composer.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, which: 229, bubbles: true });
  check(await composer.inputValue() === "ยังพิมพ์ข้อความอยู่", "IME confirmation Enter submitted the chat");
  check(await page.locator('[data-role="user"]').count() === 0, "IME confirmation Enter added a user message");
  await composer.fill("submit with Enter");
  const normalEnter = await composer.evaluate((element) => {
    let submitted = false;
    element.form!.addEventListener("submit", (event) => { submitted = true; event.preventDefault(); event.stopImmediatePropagation(); }, { capture: true, once: true });
    const key = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    element.dispatchEvent(key);
    return { submitted, defaultPrevented: key.defaultPrevented };
  });
  check(normalEnter.submitted, "normal Enter did not submit the composer form");
  check(normalEnter.defaultPrevented, "normal submit Enter was not prevented");
  check(await composer.inputValue() === "submit with Enter", "normal Enter changed the draft before submission");
  // The page fits the screen: only the chat scrolls, the composer rests at the bottom and grows with a long paste.
  const fit = await page.evaluate(() => {
    const main = document.querySelector("#main-content")!;
    const disclaimer = [...document.querySelectorAll("p")].find((node) => node.textContent?.includes("double-check"))!.getBoundingClientRect();
    return { mainOverflow: main.scrollHeight - main.clientHeight, disclaimerGap: innerHeight - disclaimer.bottom };
  });
  check(fit.mainOverflow <= 1, `main scrolls on its own beside the chat (${fit.mainOverflow}px)`);
  check(fit.disclaimerGap < 48, `the composer floats above the bottom of the screen (${fit.disclaimerGap}px gap)`);
  const emptyHeight = (await composer.boundingBox())!.height;
  await composer.fill(Array.from({ length: 30 }, (_, line) => `line ${line + 1} of a long pasted transcript`).join("\n"));
  const grown = (await composer.boundingBox())!.height;
  check(grown > emptyHeight + 80, `the composer did not grow with a long paste (${emptyHeight}px to ${grown}px)`);
  check(grown <= 900 * 0.4 + 1, `the composer outgrew 40% of the screen (${grown}px)`);
  check(await composer.evaluate((element) => element.scrollHeight > element.clientHeight), "a long paste did not scroll inside the composer");
  await page.setViewportSize({ width: 700, height: 900 });
  const narrow = (await composer.boundingBox())!.height;
  await page.setViewportSize({ width: 1440, height: 900 });
  check(narrow <= 900 * 0.4 + 1 && (await composer.boundingBox())!.height <= 900 * 0.4 + 1, "the composer outgrew 40% of the screen after a width change");
  await composer.fill("");
  check((await composer.boundingBox())!.height <= emptyHeight + 1, "the composer did not shrink back after clearing");
  await saveShot(page, { path: `${shots}/ai-new-1440.png` });
  await sidebar.getByRole("button", { name: translate("ai.search") }).click();
  await sidebar.getByRole("searchbox", { name: translate("ai.search") }).fill("release");
  check(await recents.getByRole("link").count() === 1, "search did not filter recents");
  await sidebar.getByRole("searchbox", { name: translate("ai.search") }).fill("zzz");
  await recents.getByText(translate("ai.noMatches")).waitFor();
  await sidebar.getByRole("searchbox", { name: translate("ai.search") }).fill("");
  console.log("ai ok: sidebar list and search");

  // A long answer scrolls in one place: the chat list, which starts at its end. Main and the page stay still.
  const long = await seed("Long answer", "Write a lot", Array.from({ length: 60 }, (_, n) => `Paragraph ${n + 1} of a long answer that fills the chat well beyond one screen.`).join("\n\n"), []);
  await page.goto(`${web}/${slug}/ai/${long.chat.id}`);
  await page.getByText("Paragraph 60 of a long answer").waitFor();
  const scrolling = await page.evaluate(() => {
    const main = document.querySelector("#main-content")!;
    const list = document.querySelector('[data-role="assistant"]')!.closest("div.overflow-y-auto")!;
    return { mainOverflow: main.scrollHeight - main.clientHeight, pageOverflow: document.documentElement.scrollHeight - innerHeight, listOverflow: list.scrollHeight - list.clientHeight, listFromEnd: list.scrollHeight - list.scrollTop - list.clientHeight };
  });
  check(scrolling.mainOverflow <= 1 && scrolling.pageOverflow <= 1, `a second scroll bar beside the chat list (main ${scrolling.mainOverflow}px, page ${scrolling.pageOverflow}px)`);
  check(scrolling.listOverflow > 200, "the long answer does not scroll in the chat list");
  check(scrolling.listFromEnd <= 2, `the chat did not open at its newest message (${scrolling.listFromEnd}px from the end)`);
  // Content that arrives while the reader sits at the end is followed; content that arrives after they scrolled up is not.
  const grow = () => page.evaluate(() => { const list = document.querySelector('[data-role="assistant"]')!.parentElement!; const block = document.createElement("li"); block.style.height = "400px"; list.append(block); const box = list.parentElement!; return new Promise<{ top: number; fromEnd: number }>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve({ top: box.scrollTop, fromEnd: box.scrollHeight - box.scrollTop - box.clientHeight })))); });
  check((await grow()).fromEnd <= 2, "new content did not keep a reader at the end pinned there");
  await page.locator('[data-role="assistant"]').first().evaluate((node) => { node.closest("div.overflow-y-auto")!.scrollTop = 0; });
  const held = await grow();
  check(held.top <= 2, `new content pulled a reader who scrolled up back down (scrollTop ${held.top})`);
  // A taller composer takes room from the list: a reader at the end still sees the newest line.
  await page.locator('[data-role="assistant"]').first().evaluate(async (node) => { const box = node.closest("div.overflow-y-auto")!; box.scrollTop = box.scrollHeight; await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  await composer.fill(Array.from({ length: 12 }, (_, line) => `draft ${line}`).join("\n"));
  const afterGrow = await page.evaluate(() => new Promise<number>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => { const box = document.querySelector('[data-role="assistant"]')!.closest("div.overflow-y-auto")!; resolve(box.scrollHeight - box.scrollTop - box.clientHeight); }))));
  check(afterGrow <= 2, `a taller composer hid the newest message (${afterGrow}px from the end)`);
  // Review shots: long answer with a long draft, Thai text, phone width and dark theme.
  const longShots = reviewShots("19-ai-scroll-composer");
  await page.evaluate(() => { const box = document.querySelector('[data-role="assistant"]')!.closest("div.overflow-y-auto")!; box.querySelectorAll("ol > li:not([data-role])").forEach((node) => node.remove()); box.scrollTop = box.scrollHeight; });
  const settleTheme = () => page.evaluate(async () => { await Promise.allSettled(document.getAnimations().map((animation) => animation.finished)); await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  await saveShot(page, { path: `${longShots}/long-draft-1440-light.png` });
  const theme = await page.locator("html").getAttribute("data-theme");
  await page.locator("html").evaluate((root) => root.setAttribute("data-theme", "dark"));
  await settleTheme();
  await saveShot(page, { path: `${longShots}/long-draft-1440-dark.png` });
  await page.locator("html").evaluate((root, value) => value ? root.setAttribute("data-theme", value) : root.removeAttribute("data-theme"), theme);
  await composer.fill("[00:00:00] **Speaker 1**: เออตัวที่สองคือตัวนั้นพี่ดีใจมากนะตอนที่นั่งเป็นกรรมการของไอตัวตัวอันเนี้ยครับ AI Short Case อ่ะ มันมียี่สิบกว่ายี่สิบยี่สิบสามกลุ่ม แต่ของฝั่งชุดแรกเลยของฝั่ง IT พี่ปรึกษาว่าเราที่เราเสนอมาเจ๋งอยู่แล้วนะ เนี่ยครับ\n\n[00:00:27] **Speaker 1**: ที่น้องๆทำกันมาเนี่ยตั้งแต่จ๊อบเนี่ยจริงๆมันสามอันมาปลั๊กกัน\n\n[00:00:42] **Speaker 2**: จ๊อบลาออกไปแล้ว");
  await saveShot(page, { path: `${longShots}/thai-draft-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await saveShot(page, { path: `${longShots}/thai-draft-390.png` });
  await composer.fill(Array.from({ length: 30 }, (_, line) => `line ${line + 1} of a long pasted transcript`).join("\n"));
  await saveShot(page, { path: `${longShots}/long-draft-390.png` });
  await composer.fill("");
  await page.goto(`${web}/${slug}/ai`);
  await composer.waitFor();
  await page.getByRole("button", { name: translate("ai.webSearch") }).waitFor();
  await saveShot(page, { path: `${longShots}/empty-390.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await saveShot(page, { path: `${longShots}/empty-1440.png` });
  console.log("ai ok: one scroll area, composer at the bottom and growing");

  // Rename and delete work against stored chats (and survive a reload).
  await recents.getByRole("button", { name: `${translate("ai.rename")}: Release notes` }).click();
  const renameInput = recents.getByRole("textbox", { name: translate("ai.rename") });
  const saveRename = recents.getByRole("button", { name: translate("ai.renameSave") });
  const cancelRename = recents.getByRole("button", { name: translate("ai.cancel") });
  await page.mouse.move(0, 0);
  for (const theme of ["light", "dark"]) {
    await page.locator("html").evaluate((root, value) => root.setAttribute("data-theme", value), theme);
    for (const button of [saveRename, cancelRename]) {
      await button.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
      });
      const styles = await button.evaluate((element) => ({ color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor }));
      check(styles.background === "rgba(0, 0, 0, 0)", `${theme} rename action has a filled background`);
      check(styles.color !== "rgb(255, 255, 255)", `${theme} rename action label is not readable`);
    }
    check(await saveRename.evaluate((element) => getComputedStyle(element).color) === await cancelRename.evaluate((element) => getComputedStyle(element).color), `${theme} Cancel does not match Save`);
  }
  const renameInputWidth = (await renameInput.boundingBox())!.width;
  check(renameInputWidth >= 130, `rename input is too narrow for a typical chat title (${renameInputWidth}px)`);
  await renameInput.fill("Release notes v2");
  await saveRename.click();
  await recents.getByRole("link", { name: "Release notes v2" }).waitFor();
  await page.reload();
  await page.getByRole("navigation", { name: translate("ai.recents") }).getByRole("link", { name: "Release notes v2" }).waitFor();
  check((await chats.listChats(userId, workspaceId)).some((chat) => chat.title === "Release notes v2"), "rename not stored");
  await recents.getByRole("button", { name: `${translate("ai.delete")}: Release notes v2` }).click();
  await recents.getByRole("button", { name: translate("ai.deleteYes"), exact: true }).click();
  await recents.getByText(translate("ai.deleteConfirm")).waitFor({ state: "detached" });
  await recents.getByRole("link", { name: "Release notes v2" }).waitFor({ state: "detached" });
  check(!(await chats.listChats(userId, workspaceId)).some((chat) => chat.title === "Release notes v2"), "delete not stored");
  console.log("ai ok: rename and delete");

  // A Markdown answer renders as a real heading and list.
  await recents.getByRole("link", { name: "Markdown answer" }).click();
  await page.getByRole("heading", { name: "Rollout plan" }).waitFor();
  check(await page.getByRole("listitem").filter({ hasText: "Ship the beta" }).count() >= 1, "Markdown list not rendered");
  check(await page.getByText("## Rollout plan").count() === 0, "raw Markdown marker shown");
  console.log("ai ok: markdown answer");

  // One Confirm applies the whole proposed set.
  await recents.getByRole("link", { name: "Sprint summary" }).click();
  await page.getByText("Create two work items for the launch").waitFor();
  await page.getByText(translate("ai.thoughts")).waitFor();
  await page.getByText("Launch checklist").first().waitFor();
  await page.getByText("Launch announcement").first().waitFor();
  await page.getByText(translate("ai.awaiting")).waitFor();
  check(await page.getByRole("button", { name: new RegExp(`^${translate("ai.confirmSelected")}`) }).count() === 1, "expected exactly one batch Confirm");
  for (const label of [translate("ai.copy"), translate("ai.thumbUp"), translate("ai.thumbDown"), translate("ai.regenerate"), translate("ai.convert")]) await page.getByRole("button", { name: label }).waitFor();
  await saveShot(page, { path: `${shots}/ai-confirm-1440.png` });
  await page.getByRole("button", { name: new RegExp(`^${translate("ai.confirmSelected")}`) }).click();
  await page.getByRole("status").filter({ hasText: translate("ai.confirm.confirmed") }).first().waitFor();
  const listed = await call<Array<{ title: string }>>("list_work_items", { projectId: project.id });
  check(listed.some((row) => row.title === "Launch checklist") && listed.some((row) => row.title === "Launch announcement"), "confirm did not create both work items");
  check(await page.getByRole("button", { name: new RegExp(`^${translate("ai.confirm.confirm")}`) }).count() === 0, "Confirm still visible after applying");
  console.log("ai ok: one Confirm applied the set");

  // Re-validation: the target changed after the proposal, so Confirm reports the diff first.
  await call("update_work_item", { workItemId: item.id, title: "Changed by a person" });
  await page.goto(`${web}/${slug}/ai/${stale.chat.id}`);
  await page.getByRole("button", { name: translate("ai.confirmAll"), exact: true }).click();
  await page.getByRole("alert").filter({ hasText: translate("ai.confirm.changed") }).waitFor();
  check((await call<Array<{ title: string }>>("list_work_items", { projectId: project.id })).some((row) => row.title === "Changed by a person"), "changed target was overwritten without acknowledgement");
  await page.getByRole("button", { name: translate("ai.confirm.anyway") }).click();
  await page.getByRole("status").filter({ hasText: translate("ai.confirm.confirmed") }).first().waitFor();
  check((await call<Array<{ title: string }>>("list_work_items", { projectId: project.id })).some((row) => row.title === "Renamed by AI"), "acknowledged confirm did not apply");
  console.log("ai ok: re-validation diff");

  // Expiry: an expired card has no Confirm and nothing ran.
  await page.goto(`${web}/${slug}/ai/${expiring.chat.id}`);
  await page.getByText(translate("ai.confirm.expired")).waitFor();
  check(await page.getByRole("button", { name: translate("ai.confirmAll"), exact: true }).count() === 0, "expired card offers Confirm");
  check(!(await call<Array<{ title: string }>>("list_work_items", { projectId: project.id })).some((row) => row.title === "Should never exist"), "expired proposal ran");
  console.log("ai ok: expiry");

  // Convert to page creates a wiki page through the create_wiki_page Action.
  await page.goto(`${web}/${slug}/ai/${batch.chat.id}`);
  await page.getByRole("button", { name: translate("ai.convert") }).click();
  await page.waitForURL(new RegExp(`/${slug}/wiki/[0-9a-f-]{36}`));
  const pages = await call<Array<{ title: string; contentText: string }>>("list_wiki_pages", { workspaceId });
  check(pages.some((row) => row.title === "Planned two work items."), `wiki page missing: ${JSON.stringify(pages.map((row) => row.title))}`);
  console.log("ai ok: convert to page");

  // Chat mode: dropdown with Ask and Build (default Build), stored on the chat, shown again when reopened.
  await page.goto(`${web}/${slug}/ai`);
  const modeSelect = page.getByRole("combobox", { name: translate("ai.mode") });
  await modeSelect.waitFor();
  check(JSON.stringify(await modeSelect.locator("option").allTextContents()) === JSON.stringify([translate("ai.mode.ask"), translate("ai.mode.build")]), "mode dropdown options are not Ask and Build");
  check(await modeSelect.inputValue() === "build", "default mode is not Build");
  await saveShot(page, { path: `${modeShots}/mode-build-1440.png` });
  await modeSelect.selectOption("ask");
  await page.getByRole("textbox", { name: translate("ai.message") }).fill("Create a work item called Nope");
  await page.getByRole("button", { name: translate("ai.send") }).click();
  let askChatId = "";
  for (let attempt = 0; attempt < 50 && !askChatId; attempt += 1) {
    askChatId = (await chats.listChats(userId, workspaceId)).find((chat) => chat.title === "Create a work item called Nope")?.id ?? "";
    if (!askChatId) await Bun.sleep(200);
  }
  check(askChatId !== "", "chat was not created on send");
  check((await chats.getChat(userId, askChatId))!.mode === "ask", "mode was not stored on the chat");
  await page.goto(`${web}/${slug}/ai/${askChatId}`);
  await page.getByRole("combobox", { name: translate("ai.mode") }).waitFor();
  check(await page.getByRole("combobox", { name: translate("ai.mode") }).inputValue() === "ask", "reopened chat does not show Ask");
  await saveShot(page, { path: `${modeShots}/mode-ask-reopened-1440.png` });
  await page.goto(`${web}/${slug}/ai/${batch.chat.id}`);
  await page.getByRole("combobox", { name: translate("ai.mode") }).waitFor();
  check(await page.getByRole("combobox", { name: translate("ai.mode") }).inputValue() === "build", "Build chat does not show Build");
  console.log("ai ok: chat mode");

  // Phone width: no horizontal scroll, composer reachable.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${web}/${slug}/ai/${batch.chat.id}`);
  await page.getByRole("textbox", { name: translate("ai.message") }).waitFor();
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal page scroll at 390px");
  await saveShot(page, { path: `${shots}/ai-390.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${web}/${slug}/ai/${batch.chat.id}`);
  await page.getByRole("textbox", { name: translate("ai.message") }).waitFor();
  await saveShot(page, { path: `${shots}/ai-chat-1440.png` });

  console.log("e2e ai: ok");
  await browser.close();
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  for (const server of servers) server.kill();
  await db.delete(workspaces).where(like(workspaces.slug, "e2e-%"));
  await db.delete(users).where(like(users.email, "e2e-%@example.test"));
  await client.end();
}
process.exit(failed ? 1 : 0);
