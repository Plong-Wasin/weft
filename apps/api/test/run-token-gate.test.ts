import { afterAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createDatabase, activities, comments as commentRows, notifications as notificationRows } from "@weft/db";
import { createAgentActions, commentMarkdownOptions, createProjectActions, createRuntimeDispatchActions, createWebLinkActions, createWikiActions, createWorkItemActions, withAgentProjectScope } from "@weft/actions";
import { createMemberFactory, withRollback } from "../../../packages/db/src/test-helpers";
import { scenario, memorySignalBus } from "./run-token-gate-support";

const { client, db } = createDatabase();
afterAll(async () => client.end());

test.concurrent("a Runtime Run token refuses deletes with a clear message", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, item, agent, workspace } = await scenario(transaction);
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    expect(claimed?.token).toStartWith("weft_run_");
    const token = claimed!.token;
    const deletion = await post("/actions/delete_work_item", { workItemId: item.id }, { token });
    expect(deletion.status).toBe(403);
    expect(await deletion.json()).toEqual({ error: "Agents cannot delete anything" });
    expect((await post("/actions/delete_agent", { agentId: agent.id }, { token })).status).toBe(403);
    // a safe write still works and really changes the item
    expect((await post("/actions/update_work_item", { workItemId: item.id, title: "Renamed" }, { token })).status).toBe(200);
    const stored = await (await post("/actions/get_work_item", { workspaceId: workspace.id, displayId: item.displayId }, { token })).json() as { title: string };
    expect(stored.title).toBe("Renamed");
  });
});

test.concurrent("Runtime Run credentials and completion comments identify the Agent and retain Originator authorization", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent } = await scenario(transaction);
    const member = await createMemberFactory(transaction, workspace.id, "Member");
    await createProjectActions(transaction).addProjectMember.handler({ userId: owner.id }, { projectId: project.id, userId: member.id, role: "Member" });
    await createAgentActions(transaction).setAgentAccess.handler({ userId: owner.id }, { agentId: agent.id, userIds: [owner.id, member.id] });
    const work = createWorkItemActions(transaction);
    const item = await work.createWorkItem.handler({ userId: member.id }, { projectId: project.id, title: "Credential item", assigneeIds: [agent.userId] });
    const secondItem = await work.createWorkItem.handler({ userId: member.id }, { projectId: project.id, title: "Completion item", assigneeIds: [agent.userId] });
    const claimed = await (await claim()).json() as Array<{ runId: string; token: string; workItemId: string }>;
    const credentialRun = claimed.find((run) => run.workItemId === item.id)!;
    const completionRun = claimed.find((run) => run.workItemId === secondItem.id)!;

    const created = await post("/actions/create_comment", { workItemId: item.id, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Written with the Run credential" }] }] } }, { token: credentialRun.token });
    expect(created.status).toBe(200);
    const comment = await created.json() as { authorId: string; runId: string };
    expect(comment).toMatchObject({ authorId: agent.userId, runId: credentialRun.runId });
    expect(await transaction.select({ actorId: activities.actorId, originatorId: activities.originatorId }).from(activities).where(eq(activities.runId, credentialRun.runId))).toContainEqual({ actorId: agent.userId, originatorId: member.id });

    await createRuntimeDispatchActions(transaction).finishRun(completionRun.runId, { status: "completed", finalOutput: "Completed by Runtime" });
    const [completionComment] = await transaction.select().from(commentRows).where(eq(commentRows.runId, completionRun.runId));
    expect(completionComment).toMatchObject({ authorId: agent.userId, bodyText: "Completed by Runtime" });

    await createAgentActions(transaction).setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const otherProject = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, { workspaceId: workspace.id, name: "Outside", key: `OU${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private" });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: otherProject.id, title: "Outside" });
    expect((await post("/actions/create_comment", { workItemId: outsideItem.id, bodyMarkdown: "Must be refused" }, { token: credentialRun.token })).status).not.toBe(200);
  });
});

test.concurrent("a Run token can write only in Projects the Agent belongs to, including other Workspaces", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents, work } = await scenario(transaction);
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const projectActions = createProjectActions(transaction);
    const otherProject = await projectActions.createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Originator only", key: `OY${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const otherItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: otherProject.id, title: "Originator only item" });
    const secondWorkspace = await (await post("/actions/create_workspace", { name: "Another team", slug: `other-${crypto.randomUUID()}` }, { cookie: owner.cookie })).json() as { id: string };
    const foreignProject = await projectActions.createProject.handler({ userId: owner.id }, {
      workspaceId: secondWorkspace.id, name: "Foreign", key: `FR${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const foreignItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: foreignProject.id, title: "Foreign item" });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const token = claimed!.token;

    expect((await post("/actions/create_work_item", { projectId: project.id, title: "Agent project" }, { token })).status).toBe(200);
    expect((await post("/actions/create_work_item", { projectId: otherProject.id, title: "Must fail" }, { token })).status).toBe(404);
    expect((await post("/actions/update_work_item", { workItemId: otherItem.id, title: "Must fail" }, { token })).status).toBe(404);
    expect((await post("/actions/create_comment", { workItemId: otherItem.id, bodyMarkdown: "Must fail" }, { token })).status).toBe(404);
    expect((await post("/actions/update_work_item", { workItemId: foreignItem.id, title: "Must fail" }, { token })).status).toBe(404);
  });
});

test.concurrent("a Run token cannot update a Web Link in a Project the Agent does not belong to", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const projectActions = createProjectActions(transaction);
    const outside = await projectActions.createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Originator only", key: `OL${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Outside work" });
    const links = createWebLinkActions(transaction);
    const outsideLink = await links.createWebLink.handler({ userId: owner.id }, { workItemId: outsideItem.id, url: "https://example.test/outside", title: "Outside" });
    const insideLink = await links.createWebLink.handler({ userId: owner.id }, { workItemId: (await work.createWorkItem.handler({ userId: owner.id }, { projectId: project.id, title: "Inside work" })).id, url: "https://example.test/inside", title: "Inside" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;

    const refused = await post("/actions/update_web_link", { webLinkId: outsideLink.id, title: "Should not change" }, { token: claimed!.token });
    expect(refused.status).toBe(404);
    expect((await post("/actions/update_web_link", { webLinkId: insideLink.id, title: "Allowed change" }, { token: claimed!.token })).status).toBe(200);
  });
});

test.concurrent("request_export as an Agent is limited to Projects the Agent belongs to", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Originator only", key: `EX${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowExportActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;

    expect((await post("/actions/request_export", { workspaceId: workspace.id, projectIds: [outside.id] }, { token: claimed!.token })).status).toBe(404);
    const defaultChoice = await (await post("/actions/request_export", { workspaceId: workspace.id }, { token: claimed!.token })).json() as { projectIds: string[] };
    expect(defaultChoice.projectIds).toEqual([project.id]);
  });
});

test.concurrent("Run-token wiki lookup gives the same 404 for an out-of-workspace page and a missing page", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, agent, agents } = await scenario(transaction);
    const other = await (await post("/actions/create_workspace", { name: "Other", slug: `other-${crypto.randomUUID()}` }, { cookie: owner.cookie })).json() as { id: string };
    const foreignPage = await createWikiActions(transaction).createWikiPage.handler({ userId: owner.id }, { workspaceId: other.id, title: "Foreign page" });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowFeatureActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const request = (pageId: string) => post("/actions/get_wiki_page", { pageId }, { token: claimed!.token });
    const foreign = await request(foreignPage.id);
    const missing = await request(crypto.randomUUID());
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
    expect(missing.status).toBe(404);
  });
});

test.concurrent("/api/me limits a Run token to its workspace and keeps all workspaces for a human", async () => {
  await withRollback(db, async (transaction) => {
    const { app, post, claim, owner, workspace } = await scenario(transaction);
    const other = await (await post("/actions/create_workspace", { name: "Other", slug: `other-${crypto.randomUUID()}` }, { cookie: owner.cookie })).json() as { id: string };
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const runResponse = await app.handle(new Request("http://localhost/api/me", { headers: { authorization: `Bearer ${claimed!.token}` } }));
    const runMe = await runResponse.json() as { workspaces: Array<{ id: string }> };
    expect(runMe.workspaces.map(({ id }) => id)).toEqual([workspace.id]);
    const humanResponse = await app.handle(new Request("http://localhost/api/me", { headers: { cookie: owner.cookie } }));
    const humanMe = await humanResponse.json() as { workspaces: Array<{ id: string }> };
    expect(humanMe.workspaces.map(({ id }) => id)).toContain(other.id);
    expect(humanMe.workspaces.length).toBeGreaterThan(1);
  });
});

test.concurrent("/api/events does not deliver another Originator workspace to a Run token", async () => {
  await withRollback(db, async (transaction) => {
    const bus = memorySignalBus();
    const { app, post, claim, owner, workspace } = await scenario(transaction, true, undefined, bus);
    const other = await (await post("/actions/create_workspace", { name: "Other", slug: `other-${crypto.randomUUID()}` }, { cookie: owner.cookie })).json() as { id: string };
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const stream = await app.handle(new Request("http://localhost/api/events", { headers: { authorization: `Bearer ${claimed!.token}` } }));
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    await bus.publish({ type: "change", workspaceId: other.id });
    await bus.publish({ type: "change", workspaceId: workspace.id });
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 2_000;
    while (!text.includes("data:") && Date.now() < deadline) {
      const result = await Promise.race([reader.read(), Bun.sleep(50).then(() => ({ value: undefined, done: false }))]);
      if (result.value) text += decoder.decode(result.value);
      if (result.done) break;
    }
    await reader.cancel();
    const workspaceIds = [...text.matchAll(/data: (\{[^\n]+\})/g)].map((match) => (JSON.parse(match[1]!) as { workspaceId: string }).workspaceId);
    expect(workspaceIds).toEqual([workspace.id]);
  });
});

test.concurrent("request_export explains an empty Agent Project scope accurately", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, agent, agents } = await scenario(transaction);
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowExportActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const response = await post("/actions/request_export", { workspaceId: workspace.id }, { token: claimed!.token });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "No Project in this Agent's scope" });
  });
});

test.concurrent("a Run token cannot join a Project outside the Agent's scope", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Public outside", key: `JP${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "public",
    });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowProjectActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;

    expect((await post("/actions/join_project", { projectId: outside.id }, { token: claimed!.token })).status).toBe(404);
  });
});

test.concurrent("Run-token Wiki search applies the result limit after Agent Project scope", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Wiki outside", key: `WS${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "public",
    });
    const wiki = createWikiActions(transaction);
    for (let index = 0; index < 26; index++) {
      await wiki.createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, projectId: outside.id, title: "Distinctive agent search result" });
    }
    const inScopePage = await wiki.createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, projectId: project.id, title: "A page with Distinctive agent search result" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowFeatureActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;

    const results = await (await post("/actions/search_wiki_pages", { workspaceId: workspace.id, query: "Distinctive agent search result", limit: 1 }, { token: claimed!.token })).json() as Array<{ id: string }>;
    expect(results.map((result) => result.id)).toContain(inScopePage.id);
  });
});

test.concurrent("Run-token notifications omit Wiki pages in Projects outside the Agent's scope", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Notified outside", key: `NT${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "public",
    });
    const page = await createWikiActions(transaction).createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, projectId: outside.id, title: "Hidden notification page" });
    await transaction.insert(notificationRows).values({ workspaceId: workspace.id, userId: owner.id, actorId: owner.id, kind: "mention", wikiPageId: page.id, jobId: crypto.randomUUID() });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowFeatureActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;

    const inbox = await (await post("/actions/list_notifications", { workspaceId: workspace.id }, { token: claimed!.token })).json() as { notifications: Array<{ wikiPageId: string | null }> };
    expect(inbox.notifications.map((notification) => notification.wikiPageId)).not.toContain(page.id);
  });
});

test.concurrent("stable Work item references in Agent-written comments respect Agent Project scope", async () => {
  await withRollback(db, async (transaction) => {
    const { owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Reference outside", key: `RF${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "public",
    });
    const target = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Hidden target" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });

    const resolved = await withAgentProjectScope({ agentUserId: agent.userId, workspaceId: workspace.id }, () =>
      commentMarkdownOptions(transaction, owner.id, workspace.id, project.id, `[[Hidden target|work-item:${target.id}]]`),
    );
    expect(resolved.references.map((reference) => reference.id)).not.toContain(target.id);
  });
});
