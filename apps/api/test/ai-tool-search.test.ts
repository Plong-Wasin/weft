import { expect, test } from "bun:test";
import { CORE_AI_TOOLS, applyToolSearch, buildAiTools, settledParts, toolSearchAvailable, toolSearchPrompt, toolSearchSupported, withToolSearch } from "../src/ai";
import { startupWarnings } from "../src/startup-warnings";

const env = { AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key" };
const tools = () => buildAiTools({} as never, { userId: "u", workspaceId: "w", chatId: "c", mode: "build", allowAutopilot: false }) as Record<string, { providerOptions?: Record<string, { deferLoading?: boolean }> }>;

test("tool search is available for openai and anthropic unless AI_TOOL_SEARCH is off", () => {
  expect(toolSearchAvailable({})).toBe(true);
  expect(toolSearchAvailable({ AI_PROVIDER: "anthropic", AI_MODEL: "claude-sonnet-5-5" })).toBe(true);
  expect(toolSearchAvailable({ AI_TOOL_SEARCH: "OFF" })).toBe(false);
  expect(toolSearchAvailable({ AI_PROVIDER: "other" })).toBe(false);
  expect(toolSearchAvailable({ AI_PROVIDER: "anthropic", AI_MODEL: "claude-sonnet-4-0" })).toBe(false);
});

test("only models that support tool search get it", () => {
  for (const model of ["claude-sonnet-4-5", "claude-opus-4-5", "claude-haiku-4-5", "claude-sonnet-4-5-20250929", "claude-sonnet-5-5", "claude-fable-5-2"]) expect(toolSearchSupported("anthropic", model)).toBe(true);
  for (const model of ["claude-sonnet-4-0", "claude-opus-4-1", "claude-3-5-sonnet-latest", "my-proxy-model"]) expect(toolSearchSupported("anthropic", model)).toBe(false);
  for (const model of ["gpt-5.4", "gpt-5.4-mini", "gpt-5.5-mini", "gpt-6-luna", "gpt-10"]) expect(toolSearchSupported("openai", model)).toBe(true);
  for (const model of ["gpt-5", "gpt-5.2", "gpt-4o", "o3", "gpt-5.4-nano", "gpt-35-turbo", "gpt-35-turbo-16k", "gpt-5.05"]) expect(toolSearchSupported("openai", model)).toBe(false);
});

test("the prompt tells Ask mode to search only for reads, and Build mode for writes too", () => {
  expect(toolSearchPrompt("ask")).not.toContain("create or update");
  expect(toolSearchPrompt("build")).toContain("create or update");
  expect(applyToolSearch({}, "base", "build", env).prompt).toStartWith("base\n");
});

test("a keyed server on an unsupported model gets a startup warning, a supported or switched-off one does not", () => {
  expect(startupWarnings({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", AI_MODEL: "claude-sonnet-4-0" })).toEqual([expect.stringContaining("tool search")]);
  expect(startupWarnings({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", AI_MODEL: "claude-sonnet-4-0", AI_TOOL_SEARCH: "off" })).toEqual([]);
  expect(startupWarnings({ OPENAI_API_KEY: "k" })).toEqual([]);
  expect(startupWarnings({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", AI_MODEL: "claude-sonnet-4-0", WEFT_AI_ENABLED: "false" })).toEqual([]);
});

test("every core tool exists, stays loaded, and the rest are deferred behind tool_search", () => {
  const all = tools();
  for (const name of CORE_AI_TOOLS) expect(all[name]).toBeDefined();
  const wrapped = withToolSearch(all, env) as Record<string, { providerOptions?: Record<string, { deferLoading?: boolean }> }>;
  expect(wrapped.tool_search).toBeDefined();
  for (const name of CORE_AI_TOOLS) expect(wrapped[name]!.providerOptions?.anthropic?.deferLoading).toBeUndefined();
  const deferred = Object.keys(all).filter((name) => wrapped[name]!.providerOptions?.anthropic?.deferLoading === true);
  expect(deferred.length).toBe(Object.keys(all).length - CORE_AI_TOOLS.length);
});

test("an openai chat defers under the openai key", () => {
  const wrapped = withToolSearch(tools(), { AI_PROVIDER: "openai", OPENAI_API_KEY: "test-key" }) as Record<string, { providerOptions?: Record<string, { deferLoading?: boolean }> }>;
  expect(wrapped.create_wiki_page!.providerOptions?.openai?.deferLoading).toBe(true);
});

test("a tool that already carries provider options keeps them", () => {
  const wrapped = withToolSearch({ x: { providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } } }, env) as Record<string, { providerOptions: { anthropic: Record<string, unknown> } }>;
  expect(wrapped.x!.providerOptions.anthropic).toEqual({ cacheControl: { type: "ephemeral" }, deferLoading: true });
});

test("web search stays loaded", () => {
  const wrapped = withToolSearch({ ...tools(), web_search: {} }, env) as Record<string, { providerOptions?: unknown }>;
  expect(wrapped.web_search!.providerOptions).toBeUndefined();
});

test("a stopped answer keeps only settled tool parts", () => {
  expect(settledParts([{ type: "tool-tool_search", state: "input-available" }, { type: "text" }]).map((part) => part.type)).toEqual(["text"]);
});
