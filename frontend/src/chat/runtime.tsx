// The panel's chat on assistant-ui. The server owns the conversation and the store holds
// it, so this is the library's external store runtime: it is shown our items as messages
// and calls back into the store to send, stop, retry, approve, open and delete. Nothing
// here talks to assistant-ui's hosted service, and nothing is kept twice.
import {
  type AppendMessage,
  AssistantRuntimeProvider,
  type ExternalStoreAdapter,
  type ExternalStoreThreadListAdapter,
  type ThreadMessageLike,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { webAddress } from "../components/assistant-ui/sources";
import type { Answer, Item, PageSource } from "../types";
import { filesIn, fromFile, fromPhoto, photosIn } from "./attachments";
import { usePanel, useStore } from "./hooks";
import { type OneModel, wordsOf } from "./store";

/** The items that make one runtime message: a sent message, a notice, or everything the
 * assistant said and did between two of those. */
export interface Group {
  role: "user" | "assistant" | "system";
  items: Item[];
  /** where items[0] sits in the store's items */
  start: number;
  /** what comes right before it, for the first row's avatar and spacing */
  after: Item["kind"] | undefined;
}

const ROLE = { user: "user", notice: "system", assistant: "assistant", tool: "assistant" } as const;

/** A notice about the assistant's own work belongs to its reply, among the steps. */
export const roleOf = (item: Item): Group["role"] =>
  item.kind === "notice" && item.quiet !== undefined ? "assistant" : ROLE[item.kind];

/** Group the items, giving back last time's group wherever nothing in it changed: the
 * runtime converts a message again only when its object is a new one. */
export function groupItems(items: Item[], last: Group[]): Group[] {
  const groups: Group[] = [];
  items.forEach((item, i) => {
    const role = roleOf(item);
    const open = groups[groups.length - 1];
    if (role === "assistant" && open?.role === role) open.items.push(item);
    else groups.push({ role, items: [item], start: i, after: items[i - 1]?.kind });
  });
  return groups.map((g, n) => {
    const old = last[n];
    const same =
      old &&
      old.role === g.role &&
      old.start === g.start &&
      old.after === g.after &&
      old.items.length === g.items.length &&
      old.items.every((item, i) => item === g.items[i]);
    return same ? old : g;
  });
}

/** The runtime drops empty text parts, so an empty reply (one that has not started) has
 * no part, and the parts after it move up by one. */
export const isBlank = (item: Item): boolean => item.kind === "assistant" && !item.text.trim();

/** Whether the runtime has a part for the item (toPart). The panel draws the others itself. */
export const hasPart = (item: Item): boolean =>
  item.kind === "tool" || (item.kind === "assistant" && !isBlank(item));

/** The web pages read in a reply, each once. */
export function pagesRead(items: readonly Item[]): PageSource[] {
  const pages = new Map<string, PageSource>();
  for (const item of items)
    if (item.kind === "tool")
      for (const page of item.sources ?? []) {
        const url = webAddress(page.url)?.href;
        if (url && !pages.has(url)) pages.set(url, { title: page.title, url });
      }
  return [...pages.values()];
}

type Part = Exclude<ThreadMessageLike["content"], string>[number];

function toPart(item: Item, at: number): Part[] {
  if (item.kind === "assistant") return isBlank(item) ? [] : [{ type: "text", text: item.text }];
  if (item.kind !== "tool") return [];
  const done = item.status === "ok" || item.status === "error";
  return [
    {
      type: "tool-call",
      // Some providers number their calls from 0 in every step, and the runtime needs an
      // id to be the only one in its message.
      toolCallId: `${at}:${item.id}`,
      toolName: item.name,
      args: item.args as never,
      artifact: item,
      ...(done ? { result: item.summary ?? "", isError: item.status === "error" } : {}),
      // one only a phone can answer is no approval here
      ...(item.approval && !item.approval.phoneOnly ? { approval: { id: item.id } } : {}),
    },
  ];
}

function toMessage(group: Group, n: number): ThreadMessageLike {
  const base = { id: `m${n}`, role: group.role, metadata: { custom: { group } } };
  const first = group.items[0]!;
  // a system message must have text, and an empty part would be dropped
  if (first.kind === "notice") return { ...base, content: [{ type: "text", text: first.text || " " }] };
  if (first.kind === "user") {
    const sent = [...(first.images ?? []).map(fromPhoto), ...(first.files ?? []).map(fromFile)];
    return {
      ...base,
      content: [{ type: "text", text: first.text }],
      attachments: sent.map((a, i) => ({
        ...a,
        id: String(i),
        type: a.type ?? "file",
        status: { type: "complete" as const },
      })),
    };
  }
  // The pages come last, so the items' own parts keep their numbers.
  const pages = pagesRead(group.items).map((p) => ({ type: "source" as const, sourceType: "url" as const, id: p.url, ...p }));
  return { ...base, content: [...group.items.flatMap((item, i) => toPart(item, group.start + i)), ...pages] };
}

type Queue = NonNullable<ExternalStoreAdapter<Group>["queue"]>;

const textOf = (m: AppendMessage): string =>
  m.content.map((c) => (c.type === "text" ? c.text : "")).join("");

export function RuntimeProvider({ children }: { children: ReactNode }) {
  const store = usePanel();
  const items = useStore((s) => s.items);
  const running = useStore((s) => s.running);
  const threadKey = useStore((s) => s.threadKey);
  const convId = useStore((s) => s.convId);
  const convs = useStore((s) => s.convs);
  const hits = useStore((s) => s.hits);

  const last = useRef<Group[]>([]);
  const messages = useMemo(() => (last.current = groupItems(items, last.current)), [items]);

  const threadList = useMemo((): ExternalStoreThreadListAdapter => {
    const real = (id: string) => (id === threadKey && convId ? convId : id);
    return {
      threadId: threadKey,
      threads: (hits ?? convs).map((conv) => ({
        status: "regular",
        id: conv.id === convId ? threadKey : conv.id,
        title: conv.title,
        custom: { conv },
      })),
      onSwitchToNewThread: () => store.newChat(),
      onSwitchToThread: (id) => store.open(real(id)),
      onRename: (id, title) => store.renameConv(real(id), title),
      onDelete: (id) => store.removeConv(real(id)),
    };
  }, [store, threadKey, convId, convs, hits]);

  // With a queue the composer stays open during a reply. The messages wait in the store
  // (store.take), so this only shows them to the library.
  const queued = useStore((s) => s.queued);
  const queue = useMemo((): Queue => {
    const take = (m: AppendMessage) => {
      const sent = m.attachments ?? [];
      const overCap = m.runConfig?.custom?.["overCap"] === true;
      void store.take({ text: textOf(m), photos: photosIn(sent), files: filesIn(sent), overCap });
    };
    return {
      items: queued.map((q) => {
        const text = wordsOf(q.msg);
        return { id: q.id, prompt: text, parts: [{ type: "text", text }] };
      }),
      steerItems: [],
      enqueue: take,
      // what the library calls for a message sent during a reply; ours all wait in line
      steer: take,
      move: () => undefined,
      edit: () => undefined,
      remove: (id) => store.unqueue(id),
    };
  }, [store, queued]);

  const runtime = useExternalStoreRuntime<Group>({
    messages,
    convertMessage: toMessage,
    isRunning: running,
    onNew: async (m) => queue.enqueue(m),
    queue,
    onReload: (_parent, config) => store.retry(config.runConfig?.custom?.["use"] as OneModel | undefined),
    onCancel: () => store.stop(),
    // toPart puts the item's place in front of its id
    onAddToolResult: (r) => store.answerQuestion(r.toolCallId.replace(/^\d+:/, ""), r.result as unknown as Answer),
    onRespondToToolApproval: (r) => store.answer(r.approvalId, !!r.approved, r.reason ?? ""),
    adapters: { threadList },
  });
  // Before any child's ref or effect runs: the composer's box reads it as it mounts.
  store.runtime = runtime;

  // Another chat is another composer in the runtime, and an empty one. The box still
  // holds this chat's draft, so hand it over again. Declared after the runtime's hook, so
  // it runs after the effect in there that makes the switch.
  useEffect(() => {
    runtime.thread.composer.setText(store.text);
  }, [runtime, store, threadKey]);

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>;
}
