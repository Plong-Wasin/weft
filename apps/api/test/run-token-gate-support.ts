import { runs, type Database } from "@weft/db";
import { createAgentActions, createProjectActions, createRuntimeActions, createWorkItemActions, type Signal, type SignalBus } from "@weft/actions";
import { createApp } from "../src/app";

export async function scenario(transaction: Database, allowAutopilot = true, assetStorage?: import("@weft/actions").AssetStorage, bus?: SignalBus) {
  const app = createApp(undefined, transaction, undefined, undefined, bus, undefined, undefined, undefined, undefined, undefined, { ai: true }, undefined, undefined, assetStorage);
  const post = (path: string, body: unknown, options: { cookie?: string; token?: string } = {}) => app.handle(new Request(`http://localhost${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...(options.cookie ? { cookie: options.cookie } : {}), ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) }, body: JSON.stringify(body),
  }));
  const signUp = await post("/api/auth/sign-up/email", { name: "Dev", email: `${crypto.randomUUID()}@example.test`, password: "a-secure-password" });
  const cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
  const me = await (await app.handle(new Request("http://localhost/api/me", { headers: { cookie } }))).json() as { user: { id: string } };
  const owner = { id: me.user.id, cookie };
  const workspace = await (await post("/actions/create_workspace", { name: "Team", slug: `gate-${crypto.randomUUID()}` }, { cookie })).json() as { id: string };
  if (allowAutopilot) await post("/actions/set_autopilot_setting", { workspaceId: workspace.id, allowAutopilot: true }, { cookie });
  const personal = await (await post("/actions/create_api_token", { name: "cli" }, { cookie })).json() as { token: string };
  const project = await createProjectActions(transaction).createProject.handler({ userId: owner.id }, { workspaceId: workspace.id, name: "Gate", key: `GT${crypto.randomUUID().slice(0, 4).toUpperCase()}`, visibility: "private" });
  const agents = createAgentActions(transaction);
  const agent = await agents.createAgent.handler({ userId: owner.id }, { workspaceId: workspace.id, name: "Runtime Agent", instructions: "Work", model: "default" });
  await agents.setAgentProjectAccess.handler({ userId: owner.id }, { agentId: agent.id, allProjects: true, projectIds: [] });
  const registration = await (await post("/actions/register_daemon", { hostname: "gate", version: "1", agentClis: ["claude"], capabilities: ["runtime_environment", "runtime_sandbox"] }, { token: personal.token })).json() as { runtimes: Array<{ id: string }>; daemonToken: string };
  const runtimeId = registration.runtimes[0]!.id;
  await createRuntimeActions(transaction).shareRuntime.handler({ userId: owner.id }, { runtimeId });
  await agents.updateAgent.handler({ userId: owner.id }, { agentId: agent.id, runtimeId });
  const work = createWorkItemActions(transaction);
  const item = await work.createWorkItem.handler({ userId: owner.id }, { projectId: project.id, title: "Gate item", assigneeIds: [agent.userId] });
  // Runs are claimed with the Daemon credential that registration issued, not with the Personal token.
  const claim = () => post("/api/daemon/runs/claim", {}, { token: registration.daemonToken });
  return { app, post, owner, workspace, project, agent, item, work, claim, agents };
}

export function memorySignalBus(): SignalBus {
  const listeners = new Set<(signal: Signal) => void>();
  return {
    async publish(signal) { for (const listener of listeners) listener(signal); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async ready() {}, async close() {},
  };
}

export function memoryStorage() {
  const files = new Map<string, string>();
  const storage: import("@weft/actions").AssetStorage = {
    presignPost: ({ key }) => ({ url: "http://storage.test/", fields: { key } }),
    head: async (key) => files.has(key) ? { size: Buffer.byteLength(files.get(key)!) } : null,
    read: async (key) => new TextEncoder().encode(files.get(key) ?? ""),
    put: async (key, body) => { files.set(key, typeof body === "string" ? body : new TextDecoder().decode(body)); },
    remove: async (key) => { files.delete(key); },
    copy: async (source, destination) => { const value = files.get(source); if (value === undefined) throw new Error("missing asset"); files.set(destination, value); },
    presignGet: ({ key }) => ({ url: `http://storage.test/${key}` }),
  };
  return { storage, put: (key: string, content: string) => files.set(key, content), read: (url: string) => files.get(new URL(url).pathname.slice(1)) };
}
