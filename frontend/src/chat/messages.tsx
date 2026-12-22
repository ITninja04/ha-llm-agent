// The rows of the chat. The runtime makes one message of everything the assistant said and
// did in a turn, while the panel shows a row for each piece, so a message here draws no
// box of its own ("contents") and its rows sit directly in the list.
import {
  MessagePrimitive,
  type TextMessagePartProps,
  ThreadPrimitive,
  type ToolCallMessagePartProps,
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
import { Badge } from "../components/ui/badge";
import { argsLine, CONTINUABLE, photoCount, toolIcon, toolLabel } from "./format";
import { useGroup, usePanel, useStore } from "./hooks";
import { Elapsed, FileChip, Mark } from "./parts";
import { isBlank } from "./runtime";
import { Status, type Tool, ToolCard } from "./tool";

type Of<K extends Item["kind"]> = Extract<Item, { kind: K }>;

const ACTIONS =
  "msg-actions flex gap-0.5 opacity-0 transition-opacity duration-[120ms] group-hover/row:opacity-100 focus-within:opacity-100 touch:opacity-100 narrow:opacity-100";

export function Messages() {
  return <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage, SystemMessage }} />;
}

function UserMessage() {
  const group = useGroup();
  const store = usePanel();
  const idx = group?.start ?? -1;
  const edited = useStore((s) => s.editAt === idx);
  const canEdit = useStore((s) => !!s.convId && !s.running && !s.queued.length);
  const isLast = useStore((s) => s.lastUserIndex() === idx);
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
            {isLast && (
              <IconButton
                icon="mdi:refresh"
                label={t("retry")}
                className="p-[5px]"
                onClick={() => store.runtime?.thread.startRun({ parentId: `m${groupNumber(store.items, idx)}` })}
              />
            )}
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

/** Which message of the runtime's the item at `idx` starts (see groupItems). */
function groupNumber(items: Item[], idx: number): number {
  const said = (i: Item | undefined) => i?.kind === "assistant" || i?.kind === "tool";
  let n = 0;
  for (let i = 1; i <= idx; i++) if (!said(items[i]) || !said(items[i - 1])) n++;
  return n;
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
      <div
        className={cn(
          "notice inline-flex max-w-[90%] items-center gap-1 self-center rounded-full bg-muted py-[5px] px-3.5 text-center text-[12.5px] text-muted-foreground",
          goOn && "pr-1.5",
          item.error && "error bg-destructive/10 text-destructive",
        )}
      >
        {item.detail ? (
          <details>
            <summary>{item.text}</summary>
            {item.detail}
          </details>
        ) : (
          item.text
        )}
        {goOn && (
          <Button variant="secondary" size="sm" className="ml-2" onClick={() => store.continueTurn(item.stop === "spend_cap")}>
            {t(item.stop === "spend_cap" ? "continue_anyway" : "continue")}
          </Button>
        )}
      </div>
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  const group = useGroup();
  if (!group) return null; // the runtime's own stand-in for a reply; ours is a blank item
  let parts = 0;
  const part = group.items.map((item) => (isBlank(item) ? -1 : parts++));
  const rows: ReactNode[] = [];
  for (let i = 0; i < group.items.length; i++) {
    const place = {
      first: i === 0 && (group.after === undefined || group.after === "user"),
      spaced: i === 0 && group.after === "user",
    };
    const run = toolRun(group.items, i);
    if (run.length > 1) {
      rows.push(<ToolRun key={i} tools={run.map((at) => ({ item: group.items[at] as Tool, part: part[at]! }))} {...place} />);
      i = run[run.length - 1]!;
    } else rows.push(<ReplyRow key={i} item={group.items[i]!} idx={group.start + i} part={part[i]!} {...place} />);
  }
  return <MessagePrimitive.Root className="contents">{rows}</MessagePrimitive.Root>;
}

/** Whether a tool call may be folded away. Never one that asks something, and never a
 * camera picture, which is what the person asked to see. */
const folds = (item: Item | undefined): boolean =>
  item?.kind === "tool" && item.status !== "waiting" && !item.approval && !item.image;

/** Where the calls of the run that starts at `at` sit. Blank replies between two calls do
 * not end a run: the panel puts one after every result, for the text that may come. */
function toolRun(items: Item[], at: number): number[] {
  const run: number[] = [];
  for (let i = at; i < items.length; i++) {
    if (folds(items[i])) run.push(i);
    else if (!run.length || !isBlank(items[i]!)) break;
  }
  return run;
}

const REPLY_ROW = "row reply group/row relative flex flex-wrap items-start gap-3 pl-10 narrow:pl-0";

/** Several tool calls in a row, as one line that opens: what is being done now, or how
 * many steps it took. */
function ToolRun(p: { tools: { item: Tool; part: number }[]; first: boolean; spaced: boolean }) {
  const toolsOpen = useStore((s) => s.prefs.toolsOpen);
  const now = p.tools.filter(({ item }) => item.status === "running").at(-1)?.item;
  const failed = p.tools.filter(({ item }) => item.status === "error").length;
  const names = [...new Set(p.tools.map(({ item }) => toolLabel(item.name)))].join(", ");
  return (
    <div className={cn(REPLY_ROW, p.spaced && "mt-1")}>
      {p.first && <Mark className="avatar absolute top-0 left-0 narrow:hidden" aria-hidden />}
      <details
        open={toolsOpen}
        className="tool-run group/run min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-card text-[13.5px]"
      >
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-2.5 py-2 hover:bg-softer [&::-webkit-details-marker]:hidden">
          <span className="inline-flex size-[26px] flex-none items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon icon={now ? toolIcon(now.name) : "mdi:format-list-checks"} />
          </span>
          <span className="flex-none font-semibold first-letter:uppercase">
            {now ? toolLabel(now.name) : t("steps", { count: p.tools.length })}
          </span>
          <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">
            {now ? argsLine(now.args) : names}
          </span>
          {now && <Elapsed />}
          {now && <Badge>{t("steps", { count: p.tools.length })}</Badge>}
          {failed > 0 && <Badge variant="destructive">{t("steps_failed", { count: failed })}</Badge>}
          <Status status={now ? "running" : "ok"} />
          <Icon
            icon="mdi:chevron-down"
            size={18}
            className="flex-none text-muted-foreground transition-transform duration-150 group-open/run:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-2 border-t border-border bg-softer p-2">
          {p.tools.map(({ part }) => (
            <MessagePrimitive.PartByIndex key={part} index={part} components={PARTS} />
          ))}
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
  return (
    <ToolCard
      item={p.artifact as Of<"tool">}
      onAnswer={(approved, note) => {
        // a refused answer is told in the chat (store.answer); an answer to a card that
        // was already answered elsewhere has nothing to add
        p.respondToApproval({ approved, ...(note ? { reason: note } : {}) }).catch(() => undefined);
      }}
    />
  );
}

const PARTS = { Text: TextPart, tools: { Override: ToolPart } };
