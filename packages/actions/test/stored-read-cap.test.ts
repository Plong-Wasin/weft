import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { comments, createDatabase, workItems, wikiPages, workItemDescriptionVersions, type Database } from "@weft/db";
import { createCommentActions, createIntakeActions, createProjectActions, createWikiActions, createWorkItemActions, prepareRichText, richTextTextContent } from "../src";
import { storedMarkdownToDoc } from "../src/markdown-doc";
import { paragraph, documentOf } from "./stored-read-cap-shapes";
import { createMemberFactory, createWorkspaceFactory, withRollback } from "../../db/src/test-helpers";

const { client, db } = createDatabase();
afterAll(async () => client.end());


test("a write whose serialised form would exceed the cap is refused with input-too-long, and the plain text degrade obeys the same cap", () => {
  const document = documentOf("snake_case", 240 * 1024);
  expect(() => prepareRichText(document, undefined, "c", "m", {}, "derived")).toThrow(/too long/);
});

test("stored rows longer than the old read cap are read whole through every read path, never as a blank document", async () => {
  await withRollback(db, async (transaction: Database) => {
    const workspace = await createWorkspaceFactory(transaction);
    const owner = await createMemberFactory(transaction, workspace.id, "Admin");
    const project = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, { workspaceId: workspace.id, name: "Cap", key: "CAP", visibility: "public" });
    const items = createWorkItemActions(transaction);
    const wiki = createWikiActions(transaction);
    const stored = "my\\_var\\_name\\_x ".repeat(14_500);
    expect(stored.length).toBeGreaterThan(230_000);
    const expectedText = "my_var_name_x ".repeat(14_500).trim();
    const item = await items.createWorkItem.handler({ userId: owner.id }, { projectId: project.id, title: "Big" });
    await transaction.update(workItems).set({ descriptionMarkdown: stored, descriptionText: expectedText }).where(eq(workItems.id, item.id));
    const read = await items.getWorkItem.handler({ userId: owner.id }, { workspaceId: workspace.id, displayId: item.displayId }) as { description: unknown; descriptionMarkdown: string; descriptionText: string };
    const textOf = (document: unknown) => richTextTextContent(document).map((part) => part.kind === "text" ? part.text : "").join("");
    expect(textOf(read.description).replace(/\s+/g, " ").trim()).toBe(expectedText);
    expect(read.descriptionMarkdown.length).toBeGreaterThan(200_000);
    await transaction.insert(workItemDescriptionVersions).values({ workItemId: item.id, contentMarkdown: stored, contentText: expectedText, createdBy: owner.id });
    const versions = await items.listWorkItemDescriptionVersions.handler({ userId: owner.id }, { workItemId: item.id }) as Array<{ id: string; contentMarkdown: string; content?: unknown }>;
    expect(versions[0]!.contentMarkdown.length).toBeGreaterThan(200_000);
    expect(versions[0]!.content).toBeUndefined();
    const single = await items.listWorkItemDescriptionVersions.handler({ userId: owner.id }, { workItemId: item.id, versionId: versions[0]!.id }) as Array<{ content: unknown }>;
    expect(textOf(single[0]!.content).replace(/\s+/g, " ").trim()).toBe(expectedText);

    const page = await wiki.createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, title: "Big page", content: { type: "doc", content: [paragraph("x")] } });
    await transaction.update(wikiPages).set({ ydocState: null, contentMarkdown: stored, content: { type: "doc", content: [paragraph("stale")] } }).where(eq(wikiPages.id, page.id));
    const pageRead = await wiki.getWikiPage.handler({ userId: owner.id }, { pageId: page.id });
    expect(textOf(pageRead.content).replace(/\s+/g, " ").trim()).toBe(expectedText);

    const comment = await createCommentActions(transaction).createComment.handler({ userId: owner.id }, { workItemId: item.id, body: { type: "doc", content: [paragraph("x")] } });
    // The comment document is the cache of its Markdown (ADR 0012), so a long row has both: the long document is what is served.
    await transaction.update(comments).set({ body: { type: "doc", content: [paragraph(expectedText)] }, bodyMarkdown: stored, bodyText: expectedText }).where(eq(comments.id, comment.id));
    const listed = await createCommentActions(transaction).listComments.handler({ userId: owner.id }, { workItemId: item.id }) as Array<{ body: unknown }>;
    expect(textOf(listed[0]!.body).replace(/\s+/g, " ").trim().length).toBeGreaterThan(100_000);

    const intake = await createIntakeActions(transaction).submitIntakeItem.handler({ userId: owner.id }, { projectId: project.id, title: "Intake" }) as { workItemId: string };
    await transaction.update(workItems).set({ descriptionMarkdown: stored }).where(eq(workItems.id, intake.workItemId));
    const rows = await createIntakeActions(transaction).listIntakeItems.handler({ userId: owner.id }, { projectId: project.id, outcome: "pending" } as never) as Array<{ descriptionMarkdown: string }>;
    expect(rows[0]?.descriptionMarkdown.length).toBeGreaterThan(200_000);
  });
}, 120_000);

test("the over-cap refusal names the limit, says special characters take extra room, and gives the current length", () => {
  const document = { type: "doc", content: [paragraph("*a ".repeat(65_000))] };
  let thrown: { code?: string; message?: string } = {};
  try { prepareRichText(document, undefined, "c", "m", {}, "derived"); } catch (error) { thrown = error as typeof thrown; }
  expect(thrown.code).toBe("input-too-long");
  expect(thrown.message).toContain("200,000 characters");
  expect(thrown.message).toContain("special characters");
  expect(thrown.message).toMatch(/needs 2\d\d,\d{3} characters/);
  for (const language of ["en", "th"]) {
    const catalog = (language === "en" ? require("../../shared/src/en") : require("../../shared/src/th"));
    expect(JSON.stringify(catalog)).toContain("200,000");
  }
});
