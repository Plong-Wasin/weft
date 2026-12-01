import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { createRunModel } from "../src/model";

const usage = { inputTokens: { total: 100, noCache: 10, cacheRead: 80, cacheWrite: 10 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };

test("a Run step asks both providers for input caching and reports the plain and cached input apart", async () => {
  const mock = new MockLanguageModelV4({ doGenerate: async () => ({
    content: [{ type: "text", text: "done" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [],
  }) });
  const step = await createRunModel(mock).step({ runId: "run-1", system: "s", messages: [{ role: "user", text: "hi" }] as never, tools: [] });
  expect(mock.doGenerateCalls[0]!.providerOptions).toMatchObject({ anthropic: { cacheControl: { type: "ephemeral" } }, openai: { promptCacheKey: "run-1" } });
  expect(step.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 80, cacheCreationTokens: 10 });
});
