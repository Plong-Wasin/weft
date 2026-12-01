import { afterAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createDatabase, activities, comments as commentRows, confirmations, workItems } from "@weft/db";
import { createAiTools, createCommentActions, createConfirmationStore, createCycleActions, createExportActions, createModuleActions, createProjectActions, createWebLinkActions, createWikiActions, withAgentProjectScope } from "@weft/actions";
import { createMemberFactory, withRollback } from "../../../packages/db/src/test-helpers";
import { scenario } from "./run-token-gate-support";

const { client, db } = createDatabase();
afterAll(async () => client.end());

test.concurrent("Run proposals enforce Agent Project scope before storing target snapshots", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Confirmation outside", key: `CF${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Outside" });
    const cycle = await createCycleActions(transaction).createCycle.handler({ userId: owner.id }, { projectId: outside.id, name: "Outside cycle", startDate: "2026-01-01", endDate: "2026-01-07" });
    const module = await createModuleActions(transaction).createModule.handler({ userId: owner.id }, { projectId: outside.id, name: "Outside module" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const [claimed] = await (await claim()).json() as Array<{ runId: string }>;
    const store = createConfirmationStore(transaction);
    for (const proposal of [
      { action: "update_work_item", input: { workItemId: outsideItem.id, title: "Must be refused" } },
      { action: "update_cycle", input: { cycleId: cycle.id, name: "Must be refused" } },
      { action: "update_module", input: { moduleId: module.id, name: "Must be refused" } },
    ]) {
      await expect(store.propose({ userId: owner.id, workspaceId: workspace.id, runId: claimed!.runId, ...proposal })).rejects.toMatchObject({ status: 404 });
    }
    expect(await transaction.select().from(confirmations).where(eq(confirmations.runId, claimed!.runId))).toHaveLength(0);

    await expect(store.propose({ userId: owner.id, workspaceId: workspace.id, runId: claimed!.runId, action: "update_work_item", input: { workItemId: (await work.createWorkItem.handler({ userId: owner.id }, { projectId: project.id, title: "In scope" })).id, title: "Allowed" } })).resolves.toMatchObject({ status: "pending" });
  });
});

test.concurrent("Run-token Work item and Wiki lookups hide out-of-scope targets like missing targets", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Oracle outside", key: `OR${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "public",
    });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Hidden item" });
    const outsidePage = await createWikiActions(transaction).createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, projectId: outside.id, title: "Hidden page" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowFeatureActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const token = claimed!.token;

    const hiddenItem = await post("/actions/get_work_item", { workspaceId: workspace.id, displayId: outsideItem.displayId }, { token });
    const missingItem = await post("/actions/get_work_item", { workspaceId: workspace.id, displayId: `${outside.key}-999999` }, { token });
    expect([hiddenItem.status, await hiddenItem.json()]).toEqual([404, { error: "Not found" }]);
    expect([missingItem.status, await missingItem.json()]).toEqual([404, { error: "Not found" }]);

    const hiddenPage = await post("/actions/get_wiki_page", { pageId: outsidePage.id }, { token });
    const missingPage = await post("/actions/get_wiki_page", { pageId: crypto.randomUUID() }, { token });
    expect([hiddenPage.status, await hiddenPage.json()]).toEqual([404, { error: "Not found" }]);
    expect([missingPage.status, await missingPage.json()]).toEqual([404, { error: "Not found" }]);
  });
});

test.concurrent("a Run token cannot read a workspace-level Wiki page from another workspace", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents } = await scenario(transaction);
    const secondWorkspace = await (await post("/actions/create_workspace", { name: "Second team", slug: `other-${crypto.randomUUID()}` }, { cookie: owner.cookie })).json() as { id: string };
    const page = await createWikiActions(transaction).createWikiPage.handler({ userId: owner.id }, { workspaceId: secondWorkspace.id, title: "Other workspace page" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowFeatureActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;

    expect((await post("/actions/get_wiki_page", { pageId: page.id }, { token: claimed!.token })).status).toBe(404);
  });
});

test.concurrent("a slow Agent scope does not leak into a concurrent human Project call", async () => {
  await withRollback(db, async (transaction) => {
    const { owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Human-only", key: `HM${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Human item" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const slowAgentCall = withAgentProjectScope({ agentUserId: agent.userId, workspaceId: workspace.id }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      await createCommentActions(transaction).createComment.handler({ userId: owner.id }, { workItemId: outsideItem.id, bodyMarkdown: "Agent must fail" });
    });
    const humanCall = createCommentActions(transaction).createComment.handler({ userId: owner.id }, { workItemId: outsideItem.id, bodyMarkdown: "Human succeeds" });

    await expect(slowAgentCall).rejects.toMatchObject({ status: 404 });
    await expect(humanCall).resolves.toMatchObject({ bodyText: "Human succeeds" });
  });
});

test.concurrent("Run-token workspace reads omit Projects the Agent does not belong to", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Originator only", key: `OR${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const allowedItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: project.id, title: "Agent visible" });
    const hiddenItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Agent hidden" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const token = claimed!.token;

    const listedItems = await (await post("/actions/list_workspace_work_items", { workspaceId: workspace.id }, { token })).json() as Array<{ id: string }>;
    const searchedItems = await (await post("/actions/search_work_items", { workspaceId: workspace.id, query: "Agent" }, { token })).json() as Array<{ id: string }>;
    const listedProjects = await (await post("/actions/list_projects", { workspaceId: workspace.id }, { token })).json() as Array<{ id: string }>;
    const hiddenByDisplayId = await post("/actions/get_work_item", { workspaceId: workspace.id, displayId: hiddenItem.displayId }, { token });
    expect(listedItems.map((item) => item.id)).toContain(allowedItem.id);
    expect(listedItems.map((item) => item.id)).not.toContain(hiddenItem.id);
    expect(searchedItems.map((item) => item.id)).toContain(allowedItem.id);
    expect(searchedItems.map((item) => item.id)).not.toContain(hiddenItem.id);
    expect(listedProjects.map((entry) => entry.id)).toContain(project.id);
    expect(listedProjects.map((entry) => entry.id)).not.toContain(outside.id);
    expect(hiddenByDisplayId.status).toBe(404);
  });
});

test.concurrent("server Agent Autopilot tools enforce Agent Project membership", async () => {
  await withRollback(db, async (transaction) => {
    const { owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Originator only", key: `SA${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Outside" });
    const links = createWebLinkActions(transaction);
    const outsideLink = await links.createWebLink.handler({ userId: owner.id }, { workItemId: outsideItem.id, url: "https://example.test/server-agent" });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    const tools = createAiTools(transaction, {
      userId: owner.id, workspaceId: workspace.id, chatId: crypto.randomUUID(), mode: "autopilot", allowAutopilot: true,
      agent: { agentUserId: agent.userId, runId: crypto.randomUUID(), originatorId: owner.id, autopilot: true },
    });
    const result = JSON.parse(String(await tools.find((tool) => tool.name === "update_web_link")!.execute({ webLinkId: outsideLink.id, title: "Must not update" }))) as { status?: number; error?: string };
    expect(result.status).toBe(404);
    expect(result.error).toBe("Not found");
  });
});

test.concurrent("Run-token writes using object ids all enforce Agent Project membership at project access", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const outside = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Originator only", key: `OI${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    const outsideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: outside.id, title: "Outside" });
    const insideItem = await work.createWorkItem.handler({ userId: owner.id }, { projectId: project.id, title: "Inside" });
    const outsideLink = await createWebLinkActions(transaction).createWebLink.handler({ userId: owner.id }, { workItemId: outsideItem.id, url: "https://example.test/outside" });
    const insideLink = await createWebLinkActions(transaction).createWebLink.handler({ userId: owner.id }, { workItemId: insideItem.id, url: "https://example.test/inside" });
    const outsideComment = await createCommentActions(transaction).createComment.handler({ userId: owner.id }, { workItemId: outsideItem.id, bodyMarkdown: "Before" });
    const insideComment = await createCommentActions(transaction).createComment.handler({ userId: owner.id }, { workItemId: insideItem.id, bodyMarkdown: "Before" });
    const outsideLabel = await work.createLabel.handler({ userId: owner.id }, { projectId: outside.id, name: "outside", color: "#ff0000" });
    const insideLabel = await work.createLabel.handler({ userId: owner.id }, { projectId: project.id, name: "inside", color: "#00ff00" });
    const cycleActions = createCycleActions(transaction);
    const outsideCycle = await cycleActions.createCycle.handler({ userId: owner.id }, { projectId: outside.id, name: "Outside cycle", startDate: "2099-01-01", endDate: "2099-01-14" });
    const insideCycle = await cycleActions.createCycle.handler({ userId: owner.id }, { projectId: project.id, name: "Inside cycle", startDate: "2099-01-01", endDate: "2099-01-14" });
    const moduleActions = createModuleActions(transaction);
    const outsideModule = await moduleActions.createModule.handler({ userId: owner.id }, { projectId: outside.id, name: "Outside module" });
    const insideModule = await moduleActions.createModule.handler({ userId: owner.id }, { projectId: project.id, name: "Inside module" });
    const outsidePage = await createWikiActions(transaction).createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, projectId: outside.id, title: "Outside page" });
    const insidePage = await createWikiActions(transaction).createWikiPage.handler({ userId: owner.id }, { workspaceId: workspace.id, projectId: project.id, title: "Inside page" });
    const outsideExport = await createExportActions(transaction).requestExport.handler({ userId: owner.id }, { workspaceId: workspace.id, projectIds: [outside.id] });
    const outsideState = (await work.listStates.handler({ userId: owner.id }, { projectId: outside.id })).find((state) => state.group === "backlog")!;
    const insideState = (await work.listStates.handler({ userId: owner.id }, { projectId: project.id })).find((state) => state.group === "backlog")!;
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id] });
    await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, allowFeatureActions: true, allowExportActions: true });
    const [claimed] = await (await claim()).json() as Array<{ token: string }>;
    const token = claimed!.token;
    const request = (name: string, body: unknown) => post(`/actions/${name}`, body, { token });
    const status = async (name: string, body: unknown) => (await request(name, body)).status;

    expect(await status("update_web_link", { webLinkId: outsideLink.id, title: "Changed" })).toBe(404);
    expect(await status("update_web_link", { webLinkId: insideLink.id, title: "Changed" })).toBe(200);
    expect(await status("update_label", { labelId: outsideLabel.id, name: "Changed" })).toBe(404);
    expect(await status("update_label", { labelId: insideLabel.id, name: "Changed" })).toBe(200);
    expect(await status("update_wiki_page", { pageId: outsidePage.id, title: "Changed" })).toBe(404);
    expect(await status("update_wiki_page", { pageId: insidePage.id, title: "Changed" })).toBe(200);
    expect(await status("bulk_update_work_items", { projectId: outside.id, workItemIds: [outsideItem.id], priority: "high" })).toBe(404);
    expect(await status("bulk_update_work_items", { projectId: project.id, workItemIds: [insideItem.id], priority: "high" })).toBe(200);
    expect(await status("update_comment", { commentId: outsideComment.id, bodyMarkdown: "Changed" })).toBe(404);
    expect(await status("update_comment", { commentId: insideComment.id, bodyMarkdown: "Changed" })).toBe(200);
    expect(await status("create_cycle", { projectId: outside.id, name: "Refused", startDate: "2099-02-01", endDate: "2099-02-14" })).toBe(404);
    expect(await status("create_cycle", { projectId: project.id, name: "Allowed", startDate: "2099-02-01", endDate: "2099-02-14" })).toBe(200);
    expect(await status("update_cycle", { cycleId: outsideCycle.id, name: "Changed" })).toBe(404);
    expect(await status("update_cycle", { cycleId: insideCycle.id, name: "Changed" })).toBe(200);
    expect(await status("update_module", { moduleId: outsideModule.id, name: "Changed" })).toBe(404);
    expect(await status("update_module", { moduleId: insideModule.id, name: "Changed" })).toBe(200);
    expect(await status("update_state", { stateId: outsideState.id, name: "Outside changed" })).toBe(404);
    expect(await status("update_state", { stateId: insideState.id, name: "Inside changed" })).toBe(200);
    const visibleExports = await (await request("list_exports", { workspaceId: workspace.id })).json() as Array<{ id: string }>;
    expect(visibleExports.map((entry) => entry.id)).not.toContain(outsideExport.id);
    await expect(withAgentProjectScope({ agentUserId: agent.userId, workspaceId: workspace.id }, () =>
      createExportActions(transaction).getExportDownloadUrl.handler({ userId: owner.id }, { exportId: outsideExport.id }),
    )).rejects.toMatchObject({ status: 404 });
  });
});

test.concurrent("a Run token needs both Originator access and Agent membership in the target Project", async () => {
  await withRollback(db, async (transaction) => {
    const { post, claim, owner, workspace, project, agent, agents, work } = await scenario(transaction);
    const originator = await createMemberFactory(transaction, workspace.id, "Member");
    const projects = createProjectActions(transaction);
    await projects.addProjectMember.handler({ userId: owner.id }, { projectId: project.id, userId: originator.id, role: "Member" });
    await agents.setAgentAccess.handler({ userId: owner.id }, { agentId: agent.id, userIds: [originator.id] });
    const agentOnlyProject = await projects.createProject.handler({ userId: owner.id }, {
      workspaceId: workspace.id, name: "Agent only", key: `AO${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private",
    });
    await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: false, projectIds: [project.id, agentOnlyProject.id] });
    const originatorItem = await work.createWorkItem.handler({ userId: originator.id }, { projectId: project.id, title: "Originator Run", assigneeIds: [agent.userId] });
    const credentialRun = (await (await claim()).json() as Array<{ runId: string; workItemId: string; token: string }>).find((run) => run.workItemId === originatorItem.id)!;
    const refused = await post("/actions/create_work_item", { projectId: agentOnlyProject.id, title: "Originator cannot write here" }, { token: credentialRun.token });
    expect(refused.status).toBe(404);

    const created = await (await post("/actions/create_work_item", { projectId: project.id, title: "Run-created item" }, { token: credentialRun.token })).json() as { id: string };
    const [createdRow] = await transaction.select({ createdBy: workItems.createdBy }).from(workItems).where(eq(workItems.id, created.id));
    expect(createdRow?.createdBy).toBe(originator.id);
    const [createdActivity] = await transaction.select({ actorId: activities.actorId, originatorId: activities.originatorId, runId: activities.runId }).from(activities)
      .where(eq(activities.entityId, created.id));
    expect(createdActivity).toMatchObject({ actorId: agent.userId, originatorId: originator.id, runId: credentialRun.runId });

    const commentResponse = await post("/actions/create_comment", { workItemId: originatorItem.id, bodyMarkdown: "Run attribution check" }, { token: credentialRun.token });
    expect(commentResponse.status).toBe(200);
    const [createdComment] = await transaction.select({ authorId: commentRows.authorId, runId: commentRows.runId }).from(commentRows)
      .where(eq(commentRows.workItemId, originatorItem.id));
    expect(createdComment).toEqual({ authorId: agent.userId, runId: credentialRun.runId });
    const [commentActivity] = await transaction.select({ actorId: activities.actorId, originatorId: activities.originatorId, runId: activities.runId }).from(activities)
      .where(and(eq(activities.entityId, originatorItem.id), eq(activities.field, "comment_added")));
    expect(commentActivity).toMatchObject({ actorId: agent.userId, originatorId: originator.id, runId: credentialRun.runId });
  });
});
