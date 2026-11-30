// Browser end-to-end flow: while the assistant works the chat shows a working indicator and a Stop button, and a message typed meanwhile interrupts the answer and goes out next.
// No model is needed: the chat endpoint is held open or answered by Playwright routes.
import { check, createSignedInContext, launchBrowser, startApi, startWeb, waitFor } from "./harness";
import { like } from "drizzle-orm";
import { createDatabase, users, workspaces } from "../packages/db/src";
import { translate } from "../packages/shared/src";
import { reviewShots } from "../tools/visual/paths";
import { saveShot } from "./shots";
Bun.env.OPENAI_API_KEY ??= "sk-e2e-placeholder-no-call";

const apiPort = Number(Bun.env.E2E_API_PORT ?? 31178);
const webPort = Number(Bun.env.E2E_WEB_PORT ?? 52178);
const api = `http://localhost:${apiPort}`;
const web = `http://localhost:${webPort}`;
const shots = reviewShots("19-ai-stop");
const servers = [startApi(apiPort, web), startWeb(webPort, { api })];

let failed = false;
const { client, db } = createDatabase();

try {
  await Promise.all([waitFor(`${api}/api/me`), waitFor(web)]);
  const browser = await launchBrowser();
  const slug = `e2e-${crypto.randomUUID().slice(0, 8)}`;
  const context = await createSignedInContext(browser, { viewport: { width: 1440, height: 900 } }, api, web, {
    account: { name: "Stop Tester", email: `${slug}@example.test` },
    workspace: { name: "E2E team", slug },
  });
  const page = await context.newPage();
  const sent: string[] = [];
  const stream = (text: string) => ["start", "start-step", "text-start", "text-delta", "text-end", "finish-step", "finish"].map((type) => ({ type, id: "t1", delta: text })).map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n";
  await page.route("**/api/ai/chat", async (route) => {
    const body = route.request().postDataJSON() as { messages: Array<{ parts: Array<{ text?: string }> }> };
    const text = body.messages[0]!.parts[0]!.text!;
    sent.push(text);
    // The first question never gets an answer; the second one does.
    if (sent.length === 1) { await new Promise((resolve) => setTimeout(resolve, 20_000)).catch(() => undefined); return; }
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" }, body: stream("Second answer") });
  });

  await page.goto(`${web}/${slug}/ai`);
  const composer = page.getByLabel(translate("ai.message"));
  const working = page.getByTestId("ai-working");
  const stop = page.getByRole("button", { name: translate("ai.stop"), exact: true });
  check(await working.count() === 0 && await stop.count() === 0, "idle chat shows the working indicator or Stop");

  await composer.fill("First question");
  await composer.press("Enter");
  await working.waitFor();
  await stop.waitFor();
  await saveShot(page, { path: `${shots}/busy-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await saveShot(page, { path: `${shots}/busy-390.png` });
  await composer.fill("A long follow-up typed while the assistant is still working on the first answer");
  await saveShot(page, { path: `${shots}/busy-typed-390.png` });
  await composer.fill("");
  await page.setViewportSize({ width: 1440, height: 900 });
  check(await page.getByRole("button", { name: translate("ai.sendInterrupt"), exact: true }).isDisabled(), "Send is not disabled for an empty composer while busy");

  // Stop ends the wait and keeps the question.
  await stop.click();
  await working.waitFor({ state: "detached" });
  check(await stop.count() === 0, "Stop button stays after stopping");
  await page.getByText("First question").waitFor();

  // A new message typed while the assistant works interrupts it.
  sent.length = 0;
  await composer.fill("Slow question");
  await composer.press("Enter");
  await working.waitFor();
  await composer.fill("Actually, a different question");
  await composer.press("Enter");
  await page.getByText("Second answer").waitFor();
  check(sent.length === 2 && sent[1] === "Actually, a different question", `the interrupting message was not sent next: ${JSON.stringify(sent)}`);
  await working.waitFor({ state: "detached" });

  console.log("e2e ai-stop: ok");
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
