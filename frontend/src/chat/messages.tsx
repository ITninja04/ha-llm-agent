// The rows of the chat. The runtime makes one message of everything the assistant said and
// did in a turn, while the panel shows a row for each piece, so a message here draws no
// box of its own ("contents") and its rows sit directly in the list.
import {
  MessagePrimitive,
  type TextMessagePartProps,
  ThreadPrimitive,
  type ToolCallMessagePartProps,
  useAuiState,
} from "@assistant-ui/react";
import { type ReactNode, useState } from "react";
import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { IconButton } from "../components/ui/icon-button";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import { renderMarkdown } from "../markdown";
import { withChips } from "../mentions";
import type { Item } from "../types";
import { fileOf, photoOf } from "./attachments";
import { Source } from "../components/assistant-ui/sources";
import { Badge } from "../components/ui/badge";
import { argsLine, CONTINUABLE, photoCount, toolIcon, toolLabel } from "./format";
import { useGroup, usePanel, useStore } from "./hooks";
import { Elapsed, FileChip, Mark } from "./parts";
import { hasPart, isBlank, pagesRead } from "./runtime";
import { QuestionCard } from "./question";
import { RetryMenu } from "./retry";
import { Status, type Tool, ToolCard } from "./tool";

type Of<K extends Item["kind"]> = Extract<Item, { kind: K }>;

const ACTIONS =
  "msg-actions flex gap-0.5 opacity-0 transition-opacity duration-[120ms] group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 touch:opacity-100 narrow:opacity-100";

export function Messages() {
  return <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage, SystemMessage }} />;
}

function UserMessage() {
  const group = useGroup();
  const store = usePanel();
  const idx = group?.start ?? -1;
  const edited = useStore((s) => s.editAt === idx);
  const canEdit = useStore((s) => !!s.convId && !s.running && !s.queued.length);
  const retry = useStore((s) => s.retryAt() === idx);
  if (!group) return null;
  const item = group.items[0] as Of<"user">;
  const sent = !!item.images?.length || !!item.photos || !!item.files?.length;
  return (
    <MessagePrimitive.Root className="contents">
      <div
        className={cn(
          "row user group/row flex items-center justify-end gap-3",
          item.page && "flex-wrap",
          edited && "edited",
        )}
      >
        {canEdit && (
          <div className={ACTIONS}>
            <IconButton icon="mdi:pencil-outline" label={t("edit")} className="p-[5px]" onClick={() => store.edit(idx)} />
            {retry && <RetryMenu />}
          </div>
        )}
        <div
          className={cn(
            "msg user md max-w-[78%] rounded-[18px_18px_6px_18px] bg-primary-soft px-4 py-2.5 leading-[1.65] wrap-anywhere text-foreground compact:px-3 compact:py-1.5",
            edited && "outline-2 outline-primary",
          )}
        >
          {!!item.images?.length && (
            <div className="photos mb-1.5 flex flex-wrap gap-1.5 last-of-type:mb-0">
              <MessagePrimitive.Attachments>
                {({ attachment }) => {
                  const photo = photoOf(attachment);
                  return photo ? (
                    <img
                      src={photo.url}
                      alt={t("your_photo")}
                      className="block size-[122px] rounded-[10px] border border-border object-cover"
                    />
                  ) : null;
                }}
              </MessagePrimitive.Attachments>
            </div>
          )}
          {!item.images?.length && !!item.photos && (
            <div className="mb-1 flex items-center gap-1 text-[0.85em] text-muted-foreground">
              <Icon icon="mdi:image-outline" />
              {photoCount(item.photos)} {t("not_kept")}
            </div>
          )}
          {!!item.files?.length && (
            <div className="files flex flex-wrap gap-1.5">
              <MessagePrimitive.Attachments>
                {({ attachment }) => {
                  const file = fileOf(attachment);
                  return file ? <FileChip file={file} /> : null;
                }}
              </MessagePrimitive.Attachments>
            </div>
          )}
          <div
            className={cn(sent && "mt-[0.6em]")}
            dangerouslySetInnerHTML={{ __html: withChips(renderMarkdown(item.text), store.hass) }}
          />
        </div>
        {item.page && (
          <div className="page-note mt-0.5 flex basis-full items-center justify-end gap-1 text-[0.8em] text-muted-foreground">
            <Icon icon="mdi:file-eye-outline" />
            {t("page_sent", { page: item.page })}
          </div>
        )}
      </div>
    </MessagePrimitive.Root>
  );
}

function SystemMessage() {
  const group = useGroup();
  const store = usePanel();
  const idx = group?.start ?? -1;
  const last = useStore((s) => !s.running && s.items.length - 1 === idx);
  if (!group) return null;
  const item = group.items[0] as Of<"notice">;
  const goOn = last && item.stop && CONTINUABLE.has(item.stop);
  return (
    <MessagePrimitive.Root className="contents">
      <Notice item={item} className={cn(goOn && "pr-1.5")}>
        {goOn && (
          <Button variant="secondary" size="sm" className="ml-2" onClick={() => store.continueTurn(item.stop === "spend_cap")}>
            {t(item.stop === "spend_cap" ? "continue_anyway" : "continue")}
          </Button>
        )}
      </Notice>
    </MessagePrimitive.Root>
  );
}

function Notice({ item, className, children }: { item: Of<"notice">; className?: string; children?: ReactNode }) {
  return (
    <div
      className={cn(
        "notice inline-flex max-w-[90%] items-center gap-1 self-center rounded-full bg-muted py-[5px] px-3.5 text-center text-[12.5px] text-muted-foreground",
        item.error && "error bg-destructive/10 text-destructive",
        className,
      )}
    >
      <NoticeText item={item} />
      {children}
    </div>
  );
}

function NoticeText({ item }: { item: Of<"notice"> }) {
  if (!item.detail) return item.text;
  return (
    <details>
      <summary>{item.text}</summary>
      {item.detail}
    </details>
  );
}

function AssistantMessage() {
  const group = useGroup();
  // Asked of the runtime and not of the store, which is a step ahead of it. A reply drawn
  // between the two asks for parts the runtime does not have yet, and that throws and
  // takes the whole panel down (seen in CI, 2026-12-22).
  const writing = useAuiState((s) => ["running", "requires-action"].includes(s.message.status?.type ?? ""));
  if (!group) return null; // the runtime's own stand-in for a reply; ours is a blank item
  let parts = 0;
  const part = group.items.map((item) => (hasPart(item) ? parts++ : -1));
  const rows: ReactNode[] = [];
  const row = (at: number) => {
    const item = group.items[at]!;
    rows.push(
      item.kind === "notice" ? (
        <Notice key={at} item={item} />
      ) : (
        <ReplyRow key={at} item={item} idx={group.start + at} part={part[at]!} {...place()} />
      ),
    );
  };
  const place = () => ({
    first: !rows.length && (group.after === undefined || group.after === "user"),
    spaced: !rows.length && group.after === "user",
  });
  // What was done between two pieces of text is one row, however many calls it took. What
  // the person has to see stands outside it, in order, and does not end it.
  let work: number[] = [];
  const flush = () => {
    const run = work.filter((at) => folds(group.items[at]!));
    const steps = run.filter((at) => group.items[at]!.kind === "tool").length;
    // one call needs no fold of its own
    const folded = steps > 0 && run.length > 1;
    for (const at of work) {
      // a note nobody has to read, with no run to be read in (a question's only step, say)
      if (!steps && run.includes(at)) continue;
      if (!folded || !run.includes(at)) row(at);
      else if (at === run[0])
        rows.push(
          <ToolRun key={at} steps={run.map((n) => ({ item: group.items[n] as Step, part: part[n]! }))} {...place()} />,
        );
    }
    work = [];
  };
  group.items.forEach((item, at) => {
    if (item.kind === "tool" || item.kind === "notice") work.push(at);
    // A blank reply is only the place for text that may come, and the last one shows that
    // the model is thinking. It ends nothing.
    else if (!isBlank(item) || at === group.items.length - 1) {
      flush();
      row(at);
    }
  });
  flush();
  const pages = pagesRead(group.items).length;
  if (pages && !writing && group.items.some((i) => i.kind === "assistant" && i.text)) rows.push(<Pages key="pages" from={parts} count={pages} />);
  return <MessagePrimitive.Root className="contents">{rows}</MessagePrimitive.Root>;
}

/** How many links stand under an answer before the rest are folded away. */
const PAGES = 4;

/** Links to the pages the answer was written from. `from` is the first one's part. */
function Pages({ from, count }: { from: number; count: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? count : Math.min(count, PAGES);
  return (
    <div className="pl-10 narrow:pl-0">
      <div role="group" aria-label={t("pages_read")} className="sources -mt-1 flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] text-muted-foreground">{t("pages_read")}</span>
        {Array.from({ length: shown }, (_, i) => (
          <MessagePrimitive.PartByIndex key={i} index={from + i} components={PARTS} />
        ))}
        {shown < count && (
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            {t("pages_more", { count: count - shown })}
          </Button>
        )}
      </div>
    </div>
  );
}

type Step = Tool | Of<"notice">;

/** Whether a step may be folded away. Never one that asks or asked something, never a camera
 * picture, which is what the person asked to see, and never a note that something changed. */
const folds = (item: Item): boolean =>
  item.kind === "tool" ? item.status !== "waiting" && !item.approval && !item.image && !item.question : item.kind === "notice" && !!item.quiet;

const REPLY_ROW = "row reply group/row relative flex flex-wrap items-start gap-3 pl-10 narrow:pl-0";

/** The steps between two pieces of text, as one line that opens: what is being done now,
 * or how many calls it took. */
function ToolRun(p: { steps: { item: Step; part: number }[]; first: boolean; spaced: boolean }) {
  const toolsOpen = useStore((s) => s.prefs.toolsOpen);
  const tools = p.steps.map(({ item }) => item).filter((item) => item.kind === "tool");
  const now = tools.filter((item) => item.status === "running").at(-1);
  // a single call with a note is named like the call it is
  const named = now ?? (tools.length === 1 ? tools[0] : undefined);
  const failed = tools.filter((item) => item.status === "error").length;
  const names = [...new Set(tools.map((item) => toolLabel(item.name)))].join(", ");
  return (
    <div className={cn(REPLY_ROW, p.spaced && "mt-1")}>
      {p.first && <Mark className="avatar absolute top-0 left-0 narrow:hidden" aria-hidden />}
      <details
        open={toolsOpen}
        className="tool-run group/run min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-card text-[13.5px]"
      >
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-2.5 py-2 hover:bg-softer [&::-webkit-details-marker]:hidden">
          <span className="inline-flex size-[26px] flex-none items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon icon={named ? toolIcon(named.name) : "mdi:format-list-checks"} />
          </span>
          <span className="flex-none font-semibold first-letter:uppercase">
            {named ? toolLabel(named.name) : t("steps", { count: tools.length })}
          </span>
          <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">
            {named ? (named.summary ?? argsLine(named.args)) : names}
          </span>
          {now && <Elapsed />}
          {now && tools.length > 1 && <Badge>{t("steps", { count: tools.length })}</Badge>}
          {failed > 0 && <Badge variant="destructive">{t("steps_failed", { count: failed })}</Badge>}
          <Status status={now ? "running" : "ok"} />
          <Icon
            icon="mdi:chevron-down"
            size={18}
            className="flex-none text-muted-foreground transition-transform duration-150 group-open/run:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-2 border-t border-border bg-softer p-2">
          {p.steps.map(({ item, part }, i) =>
            item.kind === "tool" ? (
              <MessagePrimitive.PartByIndex key={i} index={part} components={PARTS} />
            ) : (
              <div key={i} className="step-note px-2.5 text-[12.5px] text-muted-foreground">
                <NoticeText item={item} />
              </div>
            ),
          )}
        </div>
      </details>
    </div>
  );
}

function ReplyRow(p: { item: Item; idx: number; part: number; first: boolean; spaced: boolean }) {
  const store = usePanel();
  const last = useStore((s) => s.items.length - 1 === p.idx);
  const running = useStore((s) => s.running);
  const planning = useStore((s) => s.chatMode === "planning");
  const retry = useStore((s) => s.retryAt() === p.idx);
  if (p.part < 0 && !(last && running)) return null;
  const text = p.item.kind === "assistant" ? p.item.text : undefined;
  return (
    <div
      className={cn(
        REPLY_ROW,
        p.spaced && "mt-1",
      )}
    >
      {p.first && <Mark className="avatar absolute top-0 left-0 narrow:hidden" aria-hidden />}
      {p.part < 0 ? <Typing /> : <MessagePrimitive.PartByIndex index={p.part} components={PARTS} />}
      {p.part >= 0 && text !== undefined && last && !running && planning && (
        <div className="mt-1.5">
          <Button size="sm" className="gap-1" onClick={() => store.runPlan(text)}>
            <Icon icon="mdi:play" /> {t("run_plan")}
          </Button>
        </div>
      )}
      {p.part >= 0 && text !== undefined && !(last && running) && (
        <div className={cn(ACTIONS, "acts -mt-2.5 -ml-[5px] basis-full")}>
          <CopyButton text={text} />
          {retry && <RetryMenu />}
        </div>
      )}
    </div>
  );
}

/** The runtime's own copy button uses navigator.clipboard, which browsers offer only on
 * https pages, and many homes open Home Assistant over plain http. */
function CopyButton({ text }: { text: string }) {
  const store = usePanel();
  const [icon, setIcon] = useState("mdi:content-copy");
  return (
    <IconButton
      icon={icon}
      label={t("copy")}
      className="p-[5px]"
      onClick={async () => {
        setIcon((await store.copy(text)) ? "mdi:check" : "mdi:alert-circle-outline");
        setTimeout(() => setIcon("mdi:content-copy"), 1500);
      }}
    />
  );
}

function Typing() {
  const dot =
    "mr-1 inline-block size-[7px] rounded-full bg-muted-foreground animate-blink motion-reduce:animate-none";
  return (
    <div className="msg assistant typing min-w-0 flex-1 pt-2.5 leading-[1.65]">
      <span className={dot} />
      <span className={cn(dot, "[animation-delay:0.2s]")} />
      <span className={cn(dot, "[animation-delay:0.4s]")} />
      <Elapsed before={`${t("thinking")}, `} />
    </div>
  );
}

function TextPart({ text, status }: TextMessagePartProps) {
  return (
    <div
      className="msg assistant md min-w-0 flex-1 pt-0.5 leading-[1.65] wrap-anywhere"
      dangerouslySetInnerHTML={{ __html: renderMarkdown(text, status.type !== "running") }}
    />
  );
}

function ToolPart(p: ToolCallMessagePartProps) {
  const item = p.artifact as Of<"tool">;
  if (item.question)
    return (
      <QuestionCard question={item.question} open={item.status === "waiting"} onAnswer={(a) => p.addResult({ ...a })} />
    );
  return (
    <ToolCard
      item={item}
      onAnswer={(approved, note) => {
        // a refused answer is told in the chat (store.answer); an answer to a card that
        // was already answered elsewhere has nothing to add
        p.respondToApproval({ approved, ...(note ? { reason: note } : {}) }).catch(() => undefined);
      }}
    />
  );
}

const PARTS = { Text: TextPart, Source, tools: { Override: ToolPart } };
