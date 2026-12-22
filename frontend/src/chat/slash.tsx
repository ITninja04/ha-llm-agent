// The "/" menu: a few requests everybody has, and the person's own saved ones. It is
// assistant-ui's trigger popover. Only the key presses and the caret come from our own
// box (store.onKey, store.onInput), because the library reads them from its own textarea.
//
// Picking one puts its text in the box and does not send it, so it can be changed first.
import {
  ComposerPrimitive,
  type TriggerItem,
  type TriggerMatcher,
  unstable_useTriggerPopoverAriaProps as useMenuAria,
  unstable_useTriggerPopoverRootContext as useMenuRoot,
} from "@assistant-ui/react";
import { useEffect, useMemo } from "react";
import { Icon } from "../components/ui/icon";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import type { SavedPrompt } from "../types";
import { LIST } from "./composer";
import { usePanel, useStore } from "./hooks";

const ICONS: Record<string, string> = {
  batteries: "mdi:battery-alert-variant-outline",
  open: "mdi:door-open",
  on: "mdi:power",
  unavailable: "mdi:lan-disconnect",
  energy: "mdi:lightning-bolt-outline",
  prompt: "mdi:bookmark-outline",
  manage: "mdi:pencil-outline",
};

function allItems(prompts: readonly SavedPrompt[]): TriggerItem[] {
  const fixed = (id: string, label: string, description: string) => ({ id, type: "fixed", label, description });
  return [
    ...prompts.map((p) => ({ id: `prompt-${p.id}`, type: "prompt", label: p.name, description: p.text })),
    fixed("batteries", t("slash_batteries"), t("tip_batteries")),
    fixed("open", t("slash_open"), t("slash_open_ask")),
    fixed("on", t("slash_on"), t("tip_anything_on")),
    fixed("unavailable", t("slash_unavailable"), t("slash_unavailable_ask")),
    fixed("energy", t("slash_energy"), t("tip_energy")),
    { id: "manage", type: "manage", label: t("prompts") },
  ];
}

/** Those with a word that starts with what was typed. */
const search = (items: readonly TriggerItem[], query: string): TriggerItem[] => {
  const q = ` ${query.trim().toLowerCase()}`;
  return items.filter((i) => ` ${i.label.toLowerCase()}`.includes(q));
};

export function SlashMenu() {
  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <Menu />
    </ComposerPrimitive.TriggerPopoverRoot>
  );
}

function Menu() {
  const store = usePanel();
  const prompts = useStore((s) => s.prompts);
  const items = useMemo(() => allItems(prompts), [prompts]);
  const adapter = useMemo(
    () => ({ categories: () => [], categoryItems: () => [], search: (query: string) => search(items, query) }),
    [items],
  );
  // Only at the very start of the message, so paths and YAML type normally. And only while
  // something matches: the open menu takes Enter, and "/config" has to be sendable.
  const matcher = useMemo(
    (): TriggerMatcher => (text, char, caret) => {
      const query = text.slice(char.length, caret);
      if (!text.startsWith(char) || caret < char.length || /[\n/]/.test(query) || !search(items, query).length) return null;
      return { query, offset: 0, endOffset: caret };
    },
    [items],
  );

  const root = useMenuRoot();
  useEffect(() => {
    store.slash = () => root.getTriggers().get("/")?.resource;
    return () => {
      store.slash = undefined;
    };
  }, [store, root]);
  const aria = useMenuAria();
  useEffect(() => {
    const el = store.input?.el;
    const now = Object.entries(aria).filter(([, value]) => value !== undefined);
    for (const [name, value] of now) el?.setAttribute(name, value);
    return () => now.forEach(([name]) => el?.removeAttribute(name));
  }, [store, aria]);

  const pick = (item: TriggerItem) => {
    if (item.type === "manage") {
      store.view = "prompts";
      store.showChanges = true;
      return;
    }
    store.setText(item.description ?? "");
    const end = store.input?.value.length ?? 0;
    store.input?.setSelectionRange(end, end);
    store.input?.focus();
  };

  return (
    <ComposerPrimitive.TriggerPopover
      char="/"
      matcher={matcher}
      adapter={adapter}
      aria-label={t("slash_menu")}
      className={cn("slash max-h-[min(360px,50vh)] text-[13.5px]", LIST)}
      // the box keeps the focus, or the click would close the list before it counts
      onMouseDown={(e) => e.preventDefault()}
    >
      <ComposerPrimitive.TriggerPopover.Action onExecute={pick} removeOnExecute />
      <ComposerPrimitive.TriggerPopoverItems aria-label={t("slash_menu")}>
        {(shown) =>
          shown.map((item, i) => (
            <ComposerPrimitive.TriggerPopoverItem
              key={item.id}
              item={item}
              index={i}
              ref={(el) => {
                if (el?.hasAttribute("data-highlighted")) el.scrollIntoView({ block: "nearest" });
              }}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-start data-highlighted:bg-primary-soft",
                item.type === "manage" && "text-muted-foreground",
              )}
            >
              <Icon icon={ICONS[item.id] ?? ICONS["prompt"]!} size={18} className="flex-none text-primary" />
              <span className="max-w-[60%] flex-none overflow-hidden text-ellipsis whitespace-nowrap font-medium">{item.label}</span>
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] text-muted-foreground">
                {item.description}
              </span>
            </ComposerPrimitive.TriggerPopoverItem>
          ))
        }
      </ComposerPrimitive.TriggerPopoverItems>
    </ComposerPrimitive.TriggerPopover>
  );
}
