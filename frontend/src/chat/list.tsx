// The chat list: search, chats by day, delete. Rows come from the runtime's thread list
// (runtime.tsx hands it our chats), so its state decides which one is open.
import { ThreadListItemPrimitive, ThreadListPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { useState } from "react";
import { Icon } from "../components/ui/icon";
import { buttonVariants } from "../components/ui/button";
import { IconButton } from "../components/ui/icon-button";
import { type Key, t } from "../i18n";
import { cn } from "../lib/utils";
import type { ConvSummary } from "../types";
import { chatName, groupByDay } from "./format";
import { usePanel, useStore } from "./hooks";
import { Mark } from "./parts";

const convOf = (custom: Record<string, unknown> | undefined) => custom?.["conv"] as ConvSummary | undefined;

export function ChatList() {
  const store = usePanel();
  const query = useStore((s) => s.query);
  return (
    <nav className="flex w-64 flex-none flex-col gap-2 border-r border-border bg-sidebar px-2.5 py-3 narrow:absolute narrow:top-[60px] narrow:bottom-0 narrow:left-0 narrow:z-3 narrow:shadow-lg">
      <div className="flex items-center justify-between pt-0.5 pr-0.5 pb-1 pl-1.5">
        <span className="flex items-center gap-2.5 text-[15px] font-[650] tracking-[-0.01em]">
          <Mark />
          LLM Agent
        </span>
        <IconButton icon="mdi:square-edit-outline" label={t("new_chat")} onClick={() => store.newChat()} />
      </div>
      <label className="search flex items-center gap-1.5 rounded-[10px] border border-transparent bg-muted px-2.5 text-muted-foreground transition-[border-color,background-color] duration-[120ms] focus-within:border-[color-mix(in_srgb,var(--primary)_50%,var(--border))] focus-within:bg-card">
        <Icon icon="mdi:magnify" />
        <input
          type="search"
          className="min-w-0 flex-1 py-2 text-[14px] text-foreground outline-none"
          placeholder={t("search_chats")}
          aria-label={t("search_chats")}
          value={query}
          onChange={(e) => store.search(e.target.value)}
        />
      </label>
      <ThreadListPrimitive.Root className="convs -mx-1 flex-1 overflow-y-auto overscroll-contain px-1">
        <Chats />
      </ThreadListPrimitive.Root>
    </nav>
  );
}

function Chats() {
  const items = useAuiState((s) => s.threads.threadItems);
  const searched = useStore((s) => s.hits !== null);
  const empty = "px-2.5 py-4 text-[13px] text-muted-foreground";
  // Day headings come from the same list the rows are looked up in by index, so the two
  // never disagree, not even for the moment the runtime is a render behind the store.
  const at = new Map<ConvSummary, number>();
  items.forEach((item, i) => {
    const conv = convOf(item.custom);
    if (conv) at.set(conv, i);
  });
  if (!at.size) return <div className={empty}>{t(searched ? "no_matches" : "no_chats")}</div>;
  return groupByDay([...at.keys()], searched).map(([label, convs]) => (
    <div key={label} className="contents">
      {label && (
        <div className="px-2.5 pt-3.5 pb-1.5 text-[11.5px] font-semibold text-muted-foreground">
          {t(label as Key)}
        </div>
      )}
      {convs.map((c) => (
        <ThreadListPrimitive.ItemByIndex key={c.id} index={at.get(c)!} components={ROW} />
      ))}
    </div>
  ));
}

function Row() {
  const store = usePanel();
  const c = useAuiState((s) => convOf(s.threadListItem.custom));
  const active = useAuiState((s) => s.threads.mainThreadId === s.threadListItem.id);
  const working = useStore((s) => !!c && s.isWorking(c.id));
  const aui = useAui();
  const [naming, setNaming] = useState(false);
  if (!c) return null;
  const action = (className: string) =>
    cn(
      buttonVariants({ variant: "ghost", size: "icon" }),
      "p-[3px] opacity-0 group-hover/conv:opacity-100 focus-visible:opacity-100",
      active && "touch:opacity-100",
      className,
    );
  const rename = (title: string) => {
    if (!naming) return; // Escape closed it, and losing the field to that is a blur too
    setNaming(false);
    aui.threadListItem().rename(title);
  };
  return (
    <ThreadListItemPrimitive.Root
      className={cn(
        "conv group/conv mb-px flex min-h-[42px] items-center rounded-lg pr-1 text-[color-mix(in_srgb,var(--foreground)_82%,transparent)] transition-colors duration-[120ms] hover:bg-accent",
        active && "active bg-accent text-foreground",
      )}
    >
      {naming && (
        <input
          className="rename mx-1 min-w-0 flex-1 rounded-md border border-primary bg-card px-1.5 py-1 text-[13.5px] text-foreground outline-none touch:text-[16px]"
          aria-label={t("chat_name")}
          defaultValue={chatName(c.title)}
          maxLength={120}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => rename(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
            e.preventDefault(); // Escape would stop the running reply (layout.tsx)
            if (e.key === "Enter") rename(e.currentTarget.value);
            else setNaming(false);
          }}
        />
      )}
      <ThreadListItemPrimitive.Trigger
        hidden={naming}
        className={cn(
          "block min-w-0 flex-1 cursor-pointer self-stretch overflow-hidden py-[7px] pr-1 pl-2.5 text-left text-[13.5px] text-ellipsis whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
          active && "font-semibold",
        )}
        onClick={() => {
          // The runtime does nothing for the chat that is already open. Here a click on it
          // leaves Changes or Notes, closes the list on a phone and reads the chat again.
          if (active) void store.open(c.id);
        }}
      >
        {c.source === "action" && (
          <Icon
            icon="mdi:robot-outline"
            size={14}
            className="auto mr-1 align-[-2px] text-muted-foreground"
            title={t("started_by_automation")}
          />
        )}
        {working && (
          <span
            className="working mr-1.5 inline-block size-[7px] animate-blink rounded-full bg-primary align-[1px] motion-reduce:animate-none"
            role="img"
            title={t("chat_working")}
            aria-label={t("chat_working")}
          />
        )}
        {chatName(c.title)}
        {c.snippet && c.snippet !== c.title && (
          <small className="block overflow-hidden text-[12px] font-normal text-ellipsis whitespace-nowrap text-muted-foreground">
            {c.snippet}
          </small>
        )}
      </ThreadListItemPrimitive.Trigger>
      <button
        type="button"
        hidden={naming}
        // out of the row until it is wanted, so the name keeps the room
        className={action(
          cn("ren hidden group-focus-within/conv:inline-flex group-hover/conv:inline-flex", active && "touch:inline-flex"),
        )}
        title={t("rename_chat")}
        aria-label={t("rename_chat")}
        onClick={() => setNaming(true)}
      >
        <Icon icon="mdi:pencil-outline" />
      </button>
      <ThreadListItemPrimitive.Delete
        className={action("del hover:text-destructive")}
        title={t("delete")}
        aria-label={t("delete_chat")}
      >
        <Icon icon="mdi:trash-can-outline" />
      </ThreadListItemPrimitive.Delete>
    </ThreadListItemPrimitive.Root>
  );
}

const ROW = { ThreadListItem: Row };
