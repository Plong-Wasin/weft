import { DEFAULT_MODEL, DEFAULT_PROVIDER, toolSearchSupported } from "./ai";

/** Warnings for settings that are legal but unsafe in production. Returned as lines so a test can read them. */
export function startupWarnings(env: Record<string, string | undefined>): string[] {
  const warnings: string[] = [];
  const hops = Number(env.TRUSTED_PROXY_HOPS ?? 0);
  if (env.NODE_ENV === "production" && (!Number.isFinite(hops) || hops === 0)) {
    warnings.push("TRUSTED_PROXY_HOPS is 0 in production: every caller shares one address, so one person's failed sign-ins lock sign-in for the whole company. Set it to the number of proxies in front of the API (1 behind Caddy).");
  }
  const provider = (env.AI_PROVIDER ?? DEFAULT_PROVIDER).toLowerCase();
  const model = env.AI_MODEL ?? DEFAULT_MODEL;
  const keyed = provider === "openai" ? env.OPENAI_API_KEY?.trim() : provider === "anthropic" ? env.ANTHROPIC_API_KEY?.trim() : "";
  if (keyed && env.WEFT_AI_ENABLED !== "false" && env.AI_TOOL_SEARCH?.trim().toLowerCase() !== "off" && !toolSearchSupported(provider, model)) {
    warnings.push(`AI_MODEL ${model} cannot use provider tool search (it needs Claude 4.5 or later, or GPT-5.4 or later): the AI chat sends every tool schema on every step, about 24k input tokens each. Choose a newer model.`);
  }
  return warnings;
}
