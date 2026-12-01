import { Card } from "@/ui/card";
import { Button } from "@/ui/button";
import { action, api } from "./api";
import React from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Check, ChevronRight, Copy, FilePlus, Globe, Pencil, RefreshCw, Square, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { formatDate, formatNumber, translate, translateDynamic } from "@weft/shared";
import { Link, NavLink, useNavigate } from "react-router";
import { paths } from "./routes";
import { Markdown } from "./markdown";
import { DocPreview } from "./doc-preview";
import { chosenCards } from "./proposal-selection";
import { appliedResult, autopilotResults, displayIdsIn, isApplied, targetPath, type AppliedResult } from "./ai-results";
import { ResultList } from "./ai-result-rows";
import { isNearBottom } from "./chat-scroll";
import { useTargets } from "./ai-targets";
import { humanize, summarizeProposal } from "./ai-proposal-summary";
import type { Project } from "./types";
import { markdownTitle, markdownToDoc } from "../../../packages/actions/src/markdown-doc";
import { aiStatusKey, requestAiStatus } from "./ai-status";
import { useWorkspace } from "./layouts/workspace-layout";


export type Workspace = { id: string; slug: string; name?: string };
export type Recent = { id: string; title: string; updatedAt: string };

export async function post<T>(path: string, body: unknown): Promise<T | null> {
  const response = await fetch(`${api}${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return response.ok ? await response.json() as T : null;
}

export const chatsKey = (workspaceId: string) => ["ai-chats", workspaceId] as const;
type SkillSummary = { id: string; name: string; description: string; scope: "personal" | "workspace" };

type Card = { id: string; action: string; input: Record<string, unknown>; status: "pending" | "confirmed" | "rejected" | "failed" | "expired" | "superseded"; expiresAt: string; error?: string; result?: unknown };
type Diff = Array<{ field: string; before: unknown; after: unknown }>;

function proposalId(part: { output?: unknown }) {
  try { const value = JSON.parse(String(part.output)) as { confirmationId?: string }; return value.confirmationId ?? null; } catch { return null; }
}

const iconButton = "inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-accent hover:text-foreground";

type Decision = "confirm" | "reject";

const badgeTone: Record<Card["status"], string> = {
  pending: "bg-muted text-muted-foreground",
  confirmed: "bg-muted text-foreground",
  rejected: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
  superseded: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-foreground",
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** One proposed Write action: what it will do in plain words, its key fields, and its Approve and Reject buttons. A pending card can be selected and decided on its own. Resolved cards keep a visible outcome. */
function ResultCard({ card, diff, project, selectable, selected, onSelect, onDecide, busy }: { card: Card; diff?: Diff; project?: string; selectable?: boolean; selected?: boolean; onSelect?: (value: boolean) => void; onDecide?: (decision: Decision) => void; busy?: boolean }) {
  const input = card.input;
  const summary = summarizeProposal(card.action, input);
  const verb = translateDynamic(`ai.proposal.verb.${summary.verb}`) ?? capitalize(summary.verb);
  const noun = translateDynamic(`ai.proposal.noun.${summary.noun}`) ?? humanize(summary.noun);
  const heading = `${verb} ${noun}${project ? ` ${translate("ai.proposal.in")} ${project}` : ""}`;
  const title = summary.title ?? heading;
  const pending = card.status === "pending";
  return <Card data-status={card.status} data-action={card.action} className="rounded-xl px-4 py-4">
    <div className="flex items-start gap-3">
      {pending && selectable && <Checkbox className="mt-1" checked={selected} onChange={(event) => onSelect?.(event.target.checked)} aria-label={`${translate("ai.selectCard")}: ${title}`} />}
      <div className="min-w-0 flex-1">
        <p className="m-0 text-13 font-medium text-muted-foreground">{heading}</p>
        {summary.title && <p className="m-0 mt-0.5 break-words text-16 text-foreground">{summary.title}</p>}
        {summary.fields.length > 0 && <dl className="m-0 mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-13">
          {summary.fields.map((field) => <React.Fragment key={field.key}>
            <dt className="text-muted-foreground">{translateDynamic(`ai.proposal.field.${field.key}`) ?? capitalize(humanize(field.key))}</dt>
            <dd className="m-0 break-words text-foreground">{field.value}</dd>
          </React.Fragment>)}
        </dl>}
        {summary.omitted > 0 && <p className="m-0 mt-1 text-12 text-muted-foreground">{translate("ai.proposal.omitted").replace("{count}", formatNumber(summary.omitted))}</p>}
      </div>
      {card.status !== "pending" && <span aria-hidden className={`shrink-0 rounded-full px-2 py-0.5 text-12 font-medium ${badgeTone[card.status]}`}>{translate(`ai.proposal.status.${card.status}`)}</span>}
      {pending && onDecide && <span className="flex shrink-0 gap-2">
        <Button type="button" disabled={busy} aria-label={`${translate("ai.confirm.confirm")}: ${title}`} variant="primary" onClick={() => onDecide("confirm")} className="disabled:opacity-60">{translate("ai.confirm.confirm")}</Button>
        <Button type="button" disabled={busy} aria-label={`${translate("ai.confirm.reject")}: ${title}`} onClick={() => onDecide("reject")} className="rounded-md border border-border bg-transparent font-medium text-foreground hover:bg-accent disabled:opacity-60">{translate("ai.confirm.reject")}</Button>
      </span>}
    </div>
    {diff && diff.length > 0 && <div role="alert" className="mt-2 text-13 text-destructive">
      <p>{translate("ai.confirm.changed")}</p>
      <ul>{diff.map((entry) => <li key={entry.field}>{entry.field}: {JSON.stringify(entry.before)} → {JSON.stringify(entry.after)}</li>)}</ul>
    </div>}
    {card.status !== "pending" && <p role="status" className="mt-2 text-13 text-muted-foreground">{translate(`ai.confirm.${card.status}`)}{card.error ? `: ${card.error}` : ""}</p>}
    {input.content !== undefined && input.content !== null && typeof input.content === "object" && <details className="mt-1 text-13"><summary className="cursor-pointer text-muted-foreground">{translate("ai.preview")}</summary>
      <div className="mt-2 max-h-80 overflow-auto rounded-md border border-border p-3"><DocPreview doc={input.content} /></div></details>}
    <details open={pending && (summary.omitted > 0 || (summary.title === null && summary.fields.length === 0))} className="mt-1 text-12 text-muted-foreground"><summary className="cursor-pointer">{translate("ai.details")}</summary>
      <pre className="mt-1 whitespace-pre-wrap"><code className="text-12">{card.action}</code>{"\n"}{JSON.stringify(card.input, null, 2)}</pre></details>
  </Card>;
}

/**
 * All Write actions the assistant proposed in one answer. Each pending card can be approved or rejected on its own, or the user ticks several
 * and decides them together (for example 2 of 3). Cards left undecided stay pending until the user writes again, which supersedes them.
 * Each card still expires and re-validates on its own (ADR-0002).
 */
export function ProposalSet({ ids, refreshKey, onResolved, workspaceId, slug }: { ids: string[]; refreshKey: number; onResolved?: (cards: Card[]) => void; workspaceId?: string; slug?: string }) {
  // Same cache entry as the sidebar project list, used only to name a proposal's project by its key.
  const { data: projects = [] } = useQuery({ queryKey: ["projects", workspaceId ?? ""], queryFn: async () => await action<Project[]>("list_projects", { workspaceId, archived: false }) ?? [], enabled: workspaceId !== undefined });
  const [cards, setCards] = React.useState<Record<string, Card>>({});
  const [diffs, setDiffs] = React.useState<Record<string, Diff>>({});
  const [unselected, setUnselected] = React.useState<Record<string, true>>({});
  const [busy, setBusy] = React.useState(false);
  const idsKey = ids.join(",");
  const reload = React.useCallback(async () => {
    const loaded = await Promise.all(ids.map((id) => post<Card>("/api/ai/confirmations/get", { id })));
    const present = loaded.filter((card): card is Card => card !== null);
    setCards(Object.fromEntries(present.map((card) => [card.id, card])));
    return present;
  }, [idsKey]);
  // A new user message supersedes older pending cards on the server, so reload whenever the conversation grows.
  React.useEffect(() => { void reload(); }, [reload, refreshKey]);
  const loaded = ids.map((id) => cards[id]).filter((card): card is Card => card !== undefined);
  if (loaded.length < ids.length) return <small role="status" className="text-muted-foreground">{translate("ai.loading")}</small>;
  const pending = loaded.filter((card) => card.status === "pending");
  const chosen = chosenCards(pending, unselected);
  async function decide(targets: Card[], decision: Decision) {
    setBusy(true);
    const changed: Record<string, Diff> = {};
    for (const card of targets) {
      if (decision === "reject") { await post<Card>("/api/ai/confirmations/reject", { id: card.id }); continue; }
      const outcome = await post<{ status: string; diff?: Diff }>("/api/ai/confirmations/confirm", { id: card.id, acknowledgeChanges: diffs[card.id] !== undefined });
      if (outcome?.status === "changed") changed[card.id] = outcome.diff ?? [];
    }
    setDiffs((previous) => { const next = { ...previous }; for (const card of targets) delete next[card.id]; return { ...next, ...changed }; });
    const fresh = await reload();
    setBusy(false);
    onResolved?.(fresh);
  }
  const soonest = pending.map((card) => card.expiresAt).sort()[0];
  const acknowledged = chosen.some((card) => diffs[card.id] !== undefined);
  const several = pending.length > 1;
  // An approved card with a target becomes a linked row; neighbours share one list.
  const groups: Array<Card | AppliedResult[]> = [];
  for (const card of loaded) {
    const result = slug && card.status === "confirmed" ? appliedResult(card.action, card.input, card.result) : null;
    const last = groups.at(-1);
    if (!result?.refs.length) groups.push(card);
    else if (Array.isArray(last)) last.push(result);
    else groups.push([result]);
  }
  return <div aria-label={translate("ai.confirm.card")} className="grid gap-2">
    {groups.map((card, index) => Array.isArray(card) ? <ResolvedResults key={`applied-${index}`} results={card} workspaceId={workspaceId} slug={slug!} heading={translate("ai.confirm.confirmed")} /> : <ResultCard key={card.id} card={card} diff={diffs[card.id]} project={projects.find((item) => item.id === card.input.projectId)?.key} selectable={several} selected={!unselected[card.id]} busy={busy}
      onSelect={(value) => setUnselected((previous) => { const next = { ...previous }; if (value) delete next[card.id]; else next[card.id] = true; return next; })}
      onDecide={several ? (decision) => void decide([card], decision) : undefined} />)}
    {pending.length > 0 && <div className="rounded-xl bg-muted px-4 py-4">
      <p className="text-14 font-semibold text-foreground">{translate("ai.awaiting")}</p>
      <p className="mb-2 text-14 text-muted-foreground">{translate("ai.confirmPrompt")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy || chosen.length === 0} variant="primary" onClick={() => void decide(chosen, "confirm")} className="disabled:opacity-60">{translate(acknowledged ? "ai.confirm.anyway" : several ? "ai.confirmSelected" : "ai.confirmAll")}{several && !acknowledged ? ` (${chosen.length}/${pending.length})` : ""}</Button>
        <Button type="button" disabled={busy || chosen.length === 0} onClick={() => void decide(chosen, "reject")} className="rounded-md border border-border bg-transparent font-medium text-foreground hover:bg-accent disabled:opacity-60">{translate(several ? "ai.rejectSelected" : "ai.rejectAll")}</Button>
        <small className="text-muted-foreground">{translate("ai.confirm.expires")} {formatDate(soonest!)}</small>
      </div>
    </div>}
  </div>;
}

function ResolvedResults({ results, workspaceId, slug, heading }: { results: AppliedResult[]; workspaceId?: string; slug: string; heading: string }) {
  const targets = useTargets(workspaceId, { refs: results.flatMap((result) => result.refs) });
  return <ResultList results={results} targets={targets} slug={slug} heading={heading} />;
}

/** An answer's text, with the display ids the viewer may open turned into links. */
function Answer({ text, workspace }: { text: string; workspace: Workspace }) {
  const targets = useTargets(workspace.id, { displayIds: displayIdsIn(text) });
  const links = new Map(targets?.filter((target) => target.status !== "deleted").map((target) => [target.ref, targetPath(workspace.slug, target)]));
  return <Markdown text={text} links={links} />;
}

async function convertToPage(workspaceId: string, text: string): Promise<{ id: string } | null> {
  const title = markdownTitle(text) || translate("ai.untitledPage");
  const response = await fetch(`${api}/actions/create_wiki_page`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspaceId, title, content: markdownToDoc(text) }) });
  return response.ok ? await response.json() as { id: string } : null;
}

type Rating = "up" | "down" | null;

function AnswerActions({ text, workspace, onRegenerate }: { text: string; workspace: Workspace; onRegenerate?: () => void }) {
  const [copied, setCopied] = React.useState(false);
  const [rating, setRating] = React.useState<Rating>(null);
  const [converted, setConverted] = React.useState<"idle" | "busy" | "failed">("idle");
  const navigate = useNavigate();
  async function convert() {
    setConverted("busy");
    const page = await convertToPage(workspace.id, text);
    if (!page) { setConverted("failed"); return; }
    setConverted("idle");
    navigate(paths.wikiPage(workspace.slug, page.id));
  }
  return <div className="flex items-center gap-0.5">
    <Button variant="ghost" type="button" className={iconButton} aria-label={translate("ai.copy")} title={translate("ai.copy")} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>{copied ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}</Button>
    <Button variant="ghost" type="button" className={iconButton} aria-pressed={rating === "up"} aria-label={translate("ai.thumbUp")} title={translate("ai.thumbUp")} onClick={() => setRating(rating === "up" ? null : "up")}><ThumbsUp aria-hidden size={14} className={rating === "up" ? "text-foreground" : ""} /></Button>
    <Button variant="ghost" type="button" className={iconButton} aria-pressed={rating === "down"} aria-label={translate("ai.thumbDown")} title={translate("ai.thumbDown")} onClick={() => setRating(rating === "down" ? null : "down")}><ThumbsDown aria-hidden size={14} className={rating === "down" ? "text-foreground" : ""} /></Button>
    {onRegenerate && <Button variant="ghost" type="button" className={iconButton} aria-label={translate("ai.regenerate")} title={translate("ai.regenerate")} onClick={onRegenerate}><RefreshCw aria-hidden size={14} /></Button>}
    <Button variant="ghost" type="button" disabled={converted === "busy"} className={iconButton} aria-label={translate("ai.convert")} title={translate("ai.convert")} onClick={() => void convert()}><FilePlus aria-hidden size={14} /></Button>
    {converted === "failed" && <span role="alert" className="ml-2 text-12 text-destructive">{translate("ai.convertFailed")}</span>}
  </div>;
}

export type SidecarContext = { type: "work_item" | "wiki_page"; id: string; title: string };

/** How much of an answer's input the provider served from its cache. Nothing when the provider reported no input tokens. */
function CacheLine({ usage }: { usage?: { inputTokens: number; cacheReadTokens: number } }) {
  if (!usage || usage.inputTokens <= 0) return null;
  const percent = Math.round((usage.cacheReadTokens / usage.inputTokens) * 100);
  return <p data-testid="ai-cache" className="m-0 text-12 text-muted-foreground">{translate("ai.cache").replace("{read}", formatNumber(usage.cacheReadTokens)).replace("{total}", formatNumber(usage.inputTokens)).replace("{percent}", String(percent))}</p>;
}

function Thoughts({ steps }: { steps: string[] }) {
  return <details className="group text-14 text-muted-foreground">
    <summary className="flex cursor-pointer list-none items-center gap-1"><span>{translate("ai.thoughts")}</span><ChevronRight aria-hidden size={12} className="transition-transform group-open:rotate-90" /></summary>
    <ul className="mt-1 grid gap-0.5 pl-1">{steps.map((step, index) => <li key={index} role="status">{translate("ai.thoughtsLookedUp")} {step}</li>)}</ul>
  </details>;
}

export type ChatMode = "ask" | "build" | "autopilot";

/** Build chats continue once no card of the answer is still waiting. A card that came back "changed" stays pending, and an expired one is no longer waiting. */
export function shouldContinueAfterConfirmations(mode: ChatMode, cards: Array<{ status: string; expiresAt: string }>, now = new Date()): boolean {
  return mode === "build" && cards.length > 0 && !cards.some((card) => card.status === "pending" && new Date(card.expiresAt) > now);
}

/**
 * A continuation requested while the answer still streams waits, and fires once when the chat is ready: dropping it would stall the chat, and the server would read a message that is not saved yet.
 * shouldSend runs at settle time: a card added by the stream may be pending by then, and the server answers a continuation over a pending card with 409.
 * A failed stream drops the held request instead of firing it.
 * Stop mid-stream ends in "ready" too, so a held request still fires after Stop: the user's decision on the card stands.
 */
export function createContinuationGate(send: () => void, isBusy: () => boolean, shouldSend: () => boolean | Promise<boolean> = () => true, canSend: () => boolean = () => true) {
  let waiting = false;
  return {
    request() { if (isBusy()) waiting = true; else send(); },
    /** The user pressed Stop: a held request is dropped. */
    cancel() { waiting = false; },
    async settle(status: string) {
      if (status === "error") { waiting = false; return; }
      if (status !== "ready" || !waiting) return;
      waiting = false;
      // The card fetch is slow: the user may have typed, or the fetch may have failed. Either way the held request is dropped, never fired twice.
      let ok: boolean;
      try { ok = await shouldSend(); } catch { return; }
      if (ok && !isBusy() && canSend()) send();
    },
  };
}

/** Wires ProposalSet.onResolved to the gate; mode, the last message's card ids and busy are read live, as the closure outlives renders. */
export function createConfirmationContinuation(options: { getMode: () => ChatMode; getIds: () => string[]; fetchCard: (id: string) => Promise<{ status: string; expiresAt: string } | null>; send: () => void; isBusy: () => boolean; lastIsAssistant?: () => boolean }) {
  const gate = createContinuationGate(options.send, options.isBusy, async () => {
    const cards = await Promise.all(options.getIds().map(options.fetchCard));
    return shouldContinueAfterConfirmations(options.getMode(), cards.filter((card) => card !== null));
  }, options.lastIsAssistant ?? (() => true));
  return {
    onResolved(cards: Array<{ status: string; expiresAt: string }>) { if (shouldContinueAfterConfirmations(options.getMode(), cards)) gate.request(); },
    settle: gate.settle,
    cancel: gate.cancel,
  };
}

/** A submit that ends on the assistant's own turn is a continuation: the client added no user message. */
export function isContinuationRequest(trigger: string, messages: Array<{ role: string }>): boolean {
  return trigger === "submit-message" && messages.at(-1)?.role === "assistant";
}

/** The transport for a chat: the server keeps the history, so only the newest message and the chat id travel. A continuation carries no mode or Skill. */
export function createChatTransport({ api, workspaceId, mode, skillId, webSearch, context, fetch }: { api: string; workspaceId: string; mode: ChatMode; skillId?: string; webSearch: boolean; context?: SidecarContext; fetch?: typeof globalThis.fetch }) {
  return new DefaultChatTransport({
    api,
    credentials: "include",
    ...(fetch ? { fetch } : {}),
    prepareSendMessagesRequest: ({ id, messages, trigger }) => ({ body: { id, workspaceId, messages: messages.slice(-1), ...(isContinuationRequest(trigger, messages) ? { continuation: true } : { mode, ...(skillId ? { skillId } : {}) }), ...(webSearch ? { webSearch: true } : {}), ...(context ? { context } : {}) } }),
  });
}

/** The web pages a Web search answer cites, once per URL. Only http(s) links are shown. */
export function sourcesOf(message: UIMessage): { url: string; title: string }[] {
  const seen = new Set<string>();
  return message.parts.flatMap((part) => {
    if (part.type !== "source-url" || !/^https?:\/\//i.test(part.url) || seen.has(part.url)) return [];
    seen.add(part.url);
    return [{ url: part.url, title: part.title?.trim() || part.url }];
  });
}

function Sources({ sources }: { sources: { url: string; title: string }[] }) {
  return <div className="grid gap-1 text-13 text-muted-foreground">
    <p className="m-0 font-medium">{translate("ai.sources")}</p>
    <ul className="m-0 grid list-none gap-0.5 p-0">
      {sources.map((source) => <li key={source.url} className="thai-room truncate"><a href={source.url} target="_blank" rel="noreferrer noopener" className="text-foreground hover:underline">{source.title}</a></li>)}
    </ul>
  </div>;
}

import { shouldDowngradeAutopilot } from "./autopilot-mode";

import { Checkbox } from "@/ui/checkbox";
import { Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";
export function Conversation({ workspace, chatId, initial, initialMode = "build", onSent, context }: { workspace: Workspace; chatId: string; initial: UIMessage[]; initialMode?: ChatMode; onSent: () => void; context?: SidecarContext }) {
  const [input, setInput] = React.useState("");
  const [selectedSkill, setSelectedSkill] = React.useState<SkillSummary | null>(null);
  const [skills, setSkills] = React.useState<SkillSummary[]>([]);
  const [mode, setMode] = React.useState<ChatMode>(initialMode);
  const { data: autopilotSetting } = useQuery({ queryKey: ["autopilot-setting", workspace.id], queryFn: () => action<{ allowAutopilot: boolean }>("get_autopilot_setting", { workspaceId: workspace.id }), staleTime: 15_000 });
  const { data: workspaceMembers } = useQuery({ queryKey: ["members", workspace.id], queryFn: async () => await action<Array<{ userId: string; role: string }>>("list_members", { workspaceId: workspace.id }) ?? [] });
  const { selfId } = useWorkspace();
  const canAutopilot = autopilotSetting?.allowAutopilot === true && workspaceMembers?.find((member) => member.userId === selfId)?.role !== "Guest";
  React.useEffect(() => { if (shouldDowngradeAutopilot({ mode, setting: autopilotSetting ?? undefined, members: workspaceMembers ?? undefined, selfId })) setMode("build"); }, [mode, autopilotSetting, workspaceMembers, selfId]);
  // Web search is off in every new chat; the switch only appears when the server offers it (ADR 0008).
  const [webSearch, setWebSearch] = React.useState(false);
  const { data: aiStatus } = useQuery({ queryKey: aiStatusKey(workspace.id), queryFn: () => requestAiStatus(workspace.id), staleTime: 60_000 });
  const canSearchWeb = aiStatus?.webSearch === true;
  const queryClient = useQueryClient();
  const transport = React.useMemo(() => createChatTransport({ api: `${api}/api/ai/chat`, workspaceId: workspace.id, mode, skillId: selectedSkill?.id, webSearch: canSearchWeb && webSearch, context }), [workspace.id, mode, canSearchWeb, webSearch, selectedSkill?.id, context?.type, context?.id, context?.title]);
  const { messages, sendMessage, status, error, stop } = useChat({ id: chatId, messages: initial, transport, onFinish: ({ isAbort }) => { if (!isAbort) setSelectedSkill(null); void queryClient.invalidateQueries({ queryKey: chatsKey(workspace.id) }); onSent(); } });
  const busy = status === "submitted" || status === "streaming";
  React.useEffect(() => { let active = true; void post<SkillSummary[]>("/actions/list_skills", { workspaceId: workspace.id }).then((items) => { if (active) setSkills(items ?? []); }); return () => { active = false; }; }, [workspace.id]);
  const composerRef = React.useRef<HTMLTextAreaElement>(null);
  // The list follows a streaming answer only while the reader is at its end: scrolling up must hold, even mid-answer. Sending always jumps back to the end.
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLOListElement>(null);
  const pinnedRef = React.useRef(true);
  const followEnd = React.useCallback(() => { const box = scrollerRef.current; if (box && pinnedRef.current) box.scrollTop = box.scrollHeight; }, []);
  React.useLayoutEffect(followEnd, [messages, followEnd]);
  React.useEffect(() => {
    const list = listRef.current;
    const box = scrollerRef.current;
    if (!list || !box || typeof ResizeObserver === "undefined") return;
    // Content growing and the box shrinking (a taller composer) both move the end out of view.
    const observer = new ResizeObserver(followEnd);
    observer.observe(list);
    observer.observe(box);
    return () => observer.disconnect();
  }, [followEnd]);
  // The composer grows with its text up to 40% of the screen, then scrolls inside itself.
  const fitComposer = React.useCallback(() => {
    const field = composerRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, []);
  React.useLayoutEffect(fitComposer, [input, fitComposer]);
  // A narrower or wider composer (the Sidecar drag, a rotated phone) re-wraps the text without changing it.
  React.useEffect(() => {
    const field = composerRef.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => { if (field.clientWidth !== width) { width = field.clientWidth; fitComposer(); } });
    observer.observe(field);
    return () => observer.disconnect();
  }, [fitComposer]);
  const textOf = (message: UIMessage) => message.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n\n");
  const lastUser = [...messages].reverse().find((message) => message.role === "user");
  const slash = input.match(/(?:^|\s)\/([^\s/]*)$/);
  const matchingSkills = slash ? skills.filter((skill) => skill.name.includes(slash[1]!.toLowerCase())) : [];
  // The Skill picker closes on an outside click or Escape, and stays closed until the composer text changes.
  const [dismissedSkillInput, setDismissedSkillInput] = React.useState<string | null>(null);
  const skillPickerOpen = slash !== null && dismissedSkillInput !== input;
  const composerForm = React.useRef<HTMLFormElement>(null);
  React.useEffect(() => {
    if (!slash) return;
    const onPointerDown = (event: MouseEvent) => { if (!composerForm.current?.contains(event.target as Node)) setDismissedSkillInput(input); };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [slash !== null, input]);
  function pickSkill(skill: SkillSummary) { setSelectedSkill(skill); setInput((value) => value.replace(/(?:^|\s)\/[^\s/]*$/, " ").trimStart()); }
  // The server continues a chat in the mode stored with its last message, not the dropdown's: the gate below must read the same one, or a switch made after sending either stalls the chat or earns a 409.
  const sentModeRef = React.useRef<ChatMode>(initialMode);
  // A message typed while the assistant works interrupts it: the answer is stopped and the new message goes out once the chat is ready again. Sending at once would race the aborted request's cleanup.
  const interjectionRef = React.useRef<string | null>(null);
  function send(text: string) {
    if (!text.trim()) return;
    if (busy) { interjectionRef.current = text; continuationRef.current?.cancel(); void stop(); return; }
    pinnedRef.current = true; sentModeRef.current = mode; void sendMessage({ text });
  }
  const sendRef = React.useRef(send);
  sendRef.current = send;
  React.useEffect(() => {
    if (status !== "ready" && status !== "error") return;
    const text = interjectionRef.current;
    if (text === null) return;
    interjectionRef.current = null;
    sendRef.current(text);
  }, [status]);
  // sendMessage() with no argument sends no new message: the SDK appends the continuation to the last assistant message, as the server does.
  const live = React.useRef({ mode, busy, sendMessage, ids: [] as string[], lastRole: undefined as string | undefined });
  const lastMessage = messages.at(-1);
  live.current = { mode, busy, sendMessage, lastRole: lastMessage?.role, ids: lastMessage?.role === "assistant" ? lastMessage.parts.flatMap((part) => { const id = part.type.startsWith("tool-") ? proposalId(part as { output?: unknown }) : null; return id ? [id] : []; }) : [] };
  const continuationRef = React.useRef<ReturnType<typeof createConfirmationContinuation> | null>(null);
  continuationRef.current ??= createConfirmationContinuation({
    getMode: () => sentModeRef.current,
    getIds: () => live.current.ids,
    fetchCard: (id) => post<Card>("/api/ai/confirmations/get", { id }),
    send: () => { void live.current.sendMessage(); },
    isBusy: () => live.current.busy,
    lastIsAssistant: () => live.current.lastRole === "assistant",
  });
  React.useEffect(() => { void continuationRef.current!.settle(status); }, [status]);
  const continueAfterConfirmations = (cards: Card[]) => continuationRef.current!.onResolved(cards);
  const pill = context ? context.title : workspace.name ?? workspace.slug;
  return <section aria-label={translate("ai.chat")} className="flex min-h-0 flex-1 flex-col">
    <div ref={scrollerRef} onScroll={(event) => { pinnedRef.current = isNearBottom(event.currentTarget); }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      <ol ref={listRef} aria-live="polite" className="mx-auto flex max-w-3xl list-none flex-col gap-6 p-0">
        {messages.length === 0 && <li className="grid gap-2 py-6">
          <p className="m-0 text-14 font-medium text-muted-foreground">{translate("ai.suggest.heading")}</p>
          <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-2 p-0 sm:grid-cols-2">
            {([1, 2, 3, 4] as const).map((n) => <li key={n}><Button type="button" onClick={() => { setInput(translate(`ai.suggest.${n}`)); composerRef.current?.focus(); }} className="h-auto min-h-9 w-full justify-start whitespace-normal border border-border bg-card py-2 text-left [overflow-wrap:anywhere] text-foreground hover:bg-accent">{translate(`ai.suggest.${n}`)}</Button></li>)}
          </ul>
        </li>}
        {messages.map((message, index) => {
          if (message.role === "user") return <li key={message.id} data-role="user" className="flex justify-end">
            <div className="min-w-0 max-w-[85%] rounded-2xl bg-card px-4 py-3 text-16 text-foreground"><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{textOf(message)}</p>{message.parts.filter((part) => part.type === "data-skill").map((part, i) => { const data = (part as { data?: { name?: string } }).data; return <span key={i} className="mt-2 inline-flex rounded-md border border-border px-2 py-0.5 text-12">/{data?.name}</span>; })}</div>
          </li>;
          const steps = message.parts.flatMap((part) => part.type.startsWith("tool-") && part.type !== "tool-tool_search" && !proposalId(part as { output?: unknown }) && !isApplied(part as { type: string; output?: unknown }) ? [part.type.slice(5)] : []);
          const ids = message.parts.flatMap((part) => { const id = part.type.startsWith("tool-") ? proposalId(part as { output?: unknown }) : null; return id ? [id] : []; });
          const sources = sourcesOf(message);
          const applied = autopilotResults(message.parts as Array<{ type: string; input?: unknown; output?: unknown }>);
          const text = textOf(message);
          const last = index === messages.length - 1;
          return <li key={message.id} data-role="assistant" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
            {steps.length > 0 && <Thoughts steps={steps} />}
            {applied.length > 0 && <ResolvedResults results={applied} workspaceId={workspace.id} slug={workspace.slug} heading={translate("ai.autopilot.done")} />}
            {message.parts.map((part, partIndex) => part.type === "text" ? <Answer key={partIndex} text={part.text} workspace={workspace} /> : null)}
            {sources.length > 0 && <Sources sources={sources} />}
            {ids.length > 0 && <ProposalSet ids={ids} refreshKey={messages.length} workspaceId={workspace.id} slug={workspace.slug} onResolved={last ? continueAfterConfirmations : undefined} />}
            {text && !(last && busy) && <AnswerActions text={text} workspace={workspace} onRegenerate={last && lastUser ? () => send(textOf(lastUser)) : undefined} />}
            {!(last && busy) && <CacheLine usage={(message.metadata as { usage?: { inputTokens: number; cacheReadTokens: number } } | undefined)?.usage} />}
          </li>;
        })}
        {busy && <li data-testid="ai-working" role="status" className="flex items-center gap-2 text-14 text-muted-foreground">
          <span aria-hidden className="flex items-center gap-1">{[0, 1, 2].map((dot) => <span key={dot} style={{ animationDelay: `${dot * 200}ms` }} className="size-1.5 animate-pulse rounded-full bg-muted-foreground motion-reduce:animate-none" />)}</span>
          {translate("ai.working")}
        </li>}
      </ol>
    </div>
    <div className="w-full px-4 pb-2"><div className="mx-auto w-full max-w-3xl">
      {error && <p role="alert" className="mb-2 mt-0 text-14 text-destructive">{translate(error.message.includes("rate_limited") ? "ai.rateLimited" : "ai.failed")}</p>}
      <Card as="form" ref={composerForm} onSubmit={(event) => { event.preventDefault(); const text = input.trim(); if (!text || (busy && interjectionRef.current !== null)) return; setInput(""); send(text); }} className="rounded-2xl p-3 shadow-sm sm:p-4">
        <span title={translate("ai.contextHint")} className="mb-2 flex w-fit max-w-full items-center gap-1.5 thai-room truncate rounded-md border border-border px-2 py-1 text-14 text-foreground"><span className="sr-only">{translate("ai.contextPill")}: </span>{pill}</span>
        <label className="sr-only" htmlFor={`composer-${chatId}`}>{translate("ai.message")}</label>
        {selectedSkill && <Button type="button" onClick={() => setSelectedSkill(null)} className="mb-2 inline-flex rounded-md border border-border px-2 text-foreground">/{selectedSkill.name} · {translate(selectedSkill.scope === "personal" ? "skills.personal" : "skills.workspace")} ×</Button>}
        {skillPickerOpen && <div role="listbox" aria-label={translate("skills.picker")} className="mb-2 max-h-44 overflow-auto rounded-md border border-border bg-card">{matchingSkills.map((skill) => <Button key={skill.id} type="button" role="option" onClick={() => pickSkill(skill)} className="flex w-full items-center justify-between py-2 text-left hover:bg-muted"><span>/{skill.name}</span><span className="text-12 text-muted-foreground">{translate(skill.scope === "personal" ? "skills.personal" : "skills.workspace")}</span></Button>)}{matchingSkills.length === 0 && <p className="px-3 py-2 text-13 text-muted-foreground">{translate("skills.empty")}</p>}</div>}
        <Textarea ref={composerRef} id={`composer-${chatId}`} value={input} placeholder={translate("ai.placeholder")} rows={3} onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && skillPickerOpen) { event.preventDefault(); setDismissedSkillInput(input); return; }
            if (event.key === "Enter" && !event.shiftKey) {
              // Safari can deliver the IME confirmation key after compositionend, when isComposing is already false.
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          className="-mx-2 block max-h-[40dvh] min-h-[4.5rem] w-[calc(100%+1rem)] resize-none overflow-y-auto border-0 bg-transparent px-2 py-0 text-16 text-foreground outline-none placeholder:text-muted-foreground" />
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <select value={mode} onChange={(event) => setMode(event.target.value as ChatMode)} aria-label={translate("ai.mode")} title={translate("ai.mode.hint")} className="pl-2 pr-7 py-1 text-14 text-foreground">
              <option value="ask">{translate("ai.mode.ask")}</option>
              <option value="build">{translate("ai.mode.build")}</option>
              {canAutopilot && <option value="autopilot">{translate("ai.mode.autopilot")}</option>}
            </select>
            {canSearchWeb && <Button type="button" aria-pressed={webSearch} aria-label={translate("ai.webSearch")} title={translate(webSearch ? "ai.webSearch.on" : "ai.webSearch.off")} onClick={() => setWebSearch(!webSearch)} className={`inline-flex size-8 items-center justify-center border p-0 ${webSearch ? "border-ring bg-[var(--primary)]/10 text-foreground" : "border-border bg-card text-muted-foreground"}`}><Globe aria-hidden size={16} /></Button>}
          </div>
          <div className="flex items-center gap-3">
            {busy && <Button type="button" aria-label={translate("ai.stop")} title={translate("ai.stop")} onClick={() => { const queued = interjectionRef.current; interjectionRef.current = null; if (queued !== null) setInput((value) => value || queued); continuationRef.current?.cancel(); void stop(); }} className="size-8 border border-border bg-card p-0 text-foreground hover:bg-accent"><Square aria-hidden size={14} fill="currentColor" /></Button>}
            <Button variant="primary" type="submit" aria-label={translate(busy ? "ai.sendInterrupt" : "ai.send")} title={translate(busy ? "ai.sendInterrupt" : "ai.send")} disabled={input.trim() === ""} className="size-8 p-0"><ArrowUp aria-hidden size={16} /></Button>
          </div>
        </div>
      </Card>
      <p className="py-2 text-center text-12 text-muted-foreground">{translate("ai.disclaimer")}</p>
    </div></div>
  </section>;
}

/** The AI sidebar: New chat, search and Recents with rename and delete. Chats are private to the signed-in user. */
export function AiSidebar({ workspace, activeId }: { workspace: Workspace; activeId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [query, setQuery] = React.useState("");
  const [searching, setSearching] = React.useState(false);
  const [renaming, setRenaming] = React.useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = React.useState<string | null>(null);
  const { data: recents = [] } = useQuery({ queryKey: chatsKey(workspace.id), queryFn: async () => await post<Recent[]>("/api/ai/chats", { workspaceId: workspace.id }) ?? [] });
  const refresh = () => queryClient.invalidateQueries({ queryKey: chatsKey(workspace.id) });
  const shown = recents.filter((chat) => chat.title.toLowerCase().includes(query.trim().toLowerCase()));
  async function saveRename() {
    if (!renaming || !renaming.title.trim()) return;
    await post("/api/ai/chats/rename", { chatId: renaming.id, title: renaming.title });
    setRenaming(null);
    await refresh();
  }
  async function remove(id: string) {
    await post("/api/ai/chats/delete", { chatId: id });
    setDeleting(null);
    await refresh();
    if (id === activeId) navigate(paths.ai(workspace.slug));
  }
  return <div className="flex min-h-0 flex-col gap-2">
    <div className="flex items-center gap-2">
      <NavLink end to={paths.ai(workspace.slug)} className="flex flex-1 items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-14 text-foreground hover:bg-accent aria-[current=page]:bg-accent"><Pencil aria-hidden size={14} />{translate("ai.new")}</NavLink>
      <Button type="button" aria-label={translate("ai.search")} title={translate("ai.search")} aria-pressed={searching} onClick={() => { setSearching(!searching); setQuery(""); }} className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-card p-0 text-muted-foreground hover:bg-accent"><SearchIcon /></Button>
    </div>
    {searching && <Input type="search" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={translate("ai.searchPlaceholder")} aria-label={translate("ai.search")} className="rounded-md border border-border bg-card px-2.5 py-1.5 text-14 text-foreground" />}
    <nav aria-label={translate("ai.recents")} className="min-h-0 overflow-y-auto overflow-x-hidden">
      <p className="px-2.5 pb-1 pt-3 text-12 font-medium text-muted-foreground">{translate("ai.recentsHeading")}</p>
      {recents.length === 0 ? <p className="px-2.5 text-14 text-muted-foreground">{translate("ai.noRecents")}</p>
        : shown.length === 0 ? <p className="px-2.5 text-14 text-muted-foreground">{translate("ai.noMatches")}</p>
        : <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-0.5 p-0">{shown.map((chat) => <li key={chat.id} className={`group min-w-0 rounded-md ${chat.id === activeId ? "bg-accent" : "hover:bg-accent"}`}>
          {renaming?.id === chat.id
            ? <form className="flex w-full min-w-0 items-center gap-0.5 p-0.5" onSubmit={(event) => { event.preventDefault(); void saveRename(); }}>
              <Input autoFocus value={renaming.title} onChange={(event) => setRenaming({ id: chat.id, title: event.target.value })} aria-label={translate("ai.rename")} className="min-w-0 flex-1 basis-0 rounded border border-border bg-card px-1.5 py-0.5 text-14" />
              <Button type="submit" className="shrink-0 !bg-transparent !px-0.5 !py-0.5 !text-foreground hover:!bg-accent">{translate("ai.renameSave")}</Button>
              <Button type="button" onClick={() => setRenaming(null)} className="shrink-0 !border-0 !bg-transparent !px-0.5 !py-0.5 !text-foreground hover:!bg-accent">{translate("ai.cancel")}</Button>
            </form>
            : deleting === chat.id
              ? <div className="flex items-center gap-1 px-2 py-1.5 text-13"><span className="flex-1 thai-room truncate">{translate("ai.deleteConfirm")}</span>
                <Button variant="danger" type="button" onClick={() => void remove(chat.id)} className="px-1.5 py-0.5">{translate("ai.deleteYes")}</Button>
                <Button type="button" onClick={() => setDeleting(null)} className="px-1.5 py-0.5">{translate("ai.cancel")}</Button></div>
              : <div className="flex items-center">
                <Link to={paths.aiChat(workspace.slug, chat.id)} title={chat.title} aria-current={chat.id === activeId ? "page" : undefined} className="min-w-0 flex-1 thai-room truncate px-2.5 py-1.5 text-14 text-foreground">{chat.title}</Link>
                <span className="flex pr-1 opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100">
                  <Button variant="ghost" type="button" className={iconButton} aria-label={`${translate("ai.rename")}: ${chat.title}`} onClick={() => setRenaming({ id: chat.id, title: chat.title })}><Pencil aria-hidden size={13} /></Button>
                  <Button variant="ghost" type="button" className={iconButton} aria-label={`${translate("ai.delete")}: ${chat.title}`} onClick={() => setDeleting(chat.id)}><Trash2 aria-hidden size={13} /></Button>
                </span></div>}
        </li>)}</ul>}
    </nav>
  </div>;
}

function SearchIcon() {
  return <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;
}

/** The AI chat page: the open conversation. The sidebar (AiSidebar) lists the chats. */
export function AiChatPage({ workspace, chatId }: { workspace: Workspace; chatId: string }) {
  const [initial, setInitial] = React.useState<UIMessage[] | null>(chatId ? null : []);
  const [initialMode, setInitialMode] = React.useState<ChatMode>("build");
  const [draftId, setDraftId] = React.useState(() => crypto.randomUUID());
  const [found, setFound] = React.useState(true);
  React.useEffect(() => {
    if (!chatId) { setInitial([]); setInitialMode("build"); setDraftId(crypto.randomUUID()); return; }
    setInitial(null);
    setFound(true);
    void post<{ messages: UIMessage[]; mode?: ChatMode }>("/api/ai/chats/get", { chatId }).then((chat) => { setFound(chat !== null); setInitialMode(chat?.mode ?? "build"); setInitial(chat?.messages ?? []); });
  }, [chatId]);
  const activeId = chatId || draftId;
  return <section className="-m-[var(--padding-page-x)] flex h-[calc(100%+2*var(--padding-page-x))] flex-col">
    <header className="border-b border-border px-4 py-3"><h1 className="m-0 text-16 font-medium text-foreground">{translate("ai.heading")}</h1></header>
    {initial === null ? <p role="status" className="p-4 text-muted-foreground">{translate("ai.loading")}</p>
      : !found ? <p role="alert" className="p-4 text-muted-foreground">{translate("ai.noMatches")}</p>
      : <Conversation key={activeId} workspace={workspace} chatId={activeId} initial={initial} initialMode={initialMode} onSent={() => undefined} />}
  </section>;
}
