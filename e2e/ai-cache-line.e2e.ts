// Browser end-to-end flow: an answer shows how much of its input the provider served from its cache, and an answer without usage shows nothing.
// No model is needed: the chat endpoint is answered by Playwright routes. The saved chat's usage after a reload is covered by apps/api/test/ai-chat.test.ts.
import { check, createSignedInContext, launchBrowser, startApi, startWeb, waitFor } from "./harness";
import { like } from "drizzle-orm";
import { createDatabase, users, workspaces } from "../packages/db/src";
import { translate } from "../packages/shared/src";
Bun.env.OPENAI_API_KEY ??= "sk-e2e-placeholder-no-call";

const apiPort = Number(Bun.env.E2E_API_PORT ?? 31179);
const webPort = Number(Bun.env.E2E_WEB_PORT ?? 52179);
const api = `http://localhost:${apiPort}`;
const web = `http://localhost:${webPort}`;
const servers = [startApi(apiPort, web), startWeb(webPort, { api })];

let failed = false;
const { client, db } = createDatabase();

try {
  await Promise.all([waitFor(`${api}/api/me`), waitFor(web)]);
  const browser = await launchBrowser();
  const slug = `e2e-${crypto.randomUUID().slice(0, 8)}`;
  const context = await createSignedInContext(browser, { viewport: { width: 390, height: 844 } }, api, web, {
    account: { name: "Cache Tester", email: `${slug}@example.test` },
    workspace: { name: "E2E team", slug },
  });
  const page = await context.newPage();
  let withUsage = true;
  const sse = (parts: unknown[]) => parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n";
  await page.route("**/api/ai/chat", (route) => route.fulfill({
    status: 200, headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
    body: sse([
      { type: "start" }, { type: "start-step" }, { type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: "An answer" }, { type: "text-end", id: "t1" }, { type: "finish-step" },
      { type: "finish", ...(withUsage ? { messageMetadata: { usage: { inputTokens: 100, cacheReadTokens: 80, cacheWriteTokens: 10 } } } : {}) },
    ]),
  }));

  await page.goto(`${web}/${slug}/ai`);
  const composer = page.getByLabel(translate("ai.message"));
  const line = page.getByTestId("ai-cache");
  check(await line.count() === 0, "idle chat shows a cache line");

  await composer.fill("First question");
  await composer.press("Enter");
  await page.getByText("An answer").waitFor();
  await line.waitFor();
  const expected = translate("ai.cache").replace("{read}", "80").replace("{total}", "100").replace("{percent}", "80");
  check((await line.textContent()) === expected, `cache line reads ${JSON.stringify(await line.textContent())}, expected ${JSON.stringify(expected)}`);
  const box = await line.boundingBox();
  check(box !== null && box.x >= 0 && box.x + box.width <= 390, "cache line leaves the 390px viewport");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the chat scrolls sideways at 390px");

  // An answer whose provider reported nothing shows no line.
  withUsage = false;
  await composer.fill("Second question");
  await composer.press("Enter");
  await page.getByText("An answer").nth(1).waitFor();
  check(await line.count() === 1, `an answer without usage shows a cache line (${await line.count()} lines)`);

  console.log("e2e ai-cache-line: ok");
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
