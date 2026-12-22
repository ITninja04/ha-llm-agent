// Retry, as a menu: run the last message again with this chat's model, or with another one
// for that retry only. It is a popover and not a menu, because it holds a search box.
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Input, NativeSelect } from "../components/ui/field";
import { Icon } from "../components/ui/icon";
import { IconButton } from "../components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { t } from "../i18n";
import type { Item } from "../types";
import { MODEL_ROWS } from "./format";
import { usePanel, useStore } from "./hooks";
import { ModelRows } from "./models";
import { roleOf } from "./runtime";
import type { OneModel } from "./store";

/** Which message of the runtime's the item at `idx` starts (see groupItems). */
function groupNumber(items: readonly Item[], idx: number): number {
  const said = (i: Item | undefined) => !!i && roleOf(i) === "assistant";
  let n = 0;
  for (let i = 1; i <= idx; i++) if (!said(items[i]) || !said(items[i - 1])) n++;
  return n;
}

export function RetryMenu() {
  const store = usePanel();
  const [open, setOpen] = useState(false);
  const run = (use?: OneModel) => {
    setOpen(false);
    store.runtime?.thread.startRun({
      parentId: `m${groupNumber(store.items, store.lastUserIndex())}`,
      runConfig: { custom: { use } },
    });
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next, why) => {
        // used up here, or the floating window around an embedded panel closes on it too
        if (why.reason === "escape-key") why.event.preventDefault();
        setOpen(next);
      }}
    >
      <PopoverTrigger render={<IconButton icon="mdi:refresh" label={t("retry")} className="p-[5px]" />} />
      {open && (
        <PopoverContent
          side="top"
          align="start"
          sideOffset={5}
          fit
          aria-label={t("retry")}
          className="retry flex w-[min(360px,calc(100vw-24px))] flex-col gap-2 p-2 text-[13.5px] animate-pop motion-reduce:animate-none"
        >
          <Choices run={run} />
        </PopoverContent>
      )}
    </Popover>
  );
}

function Choices({ run }: { run: (use?: OneModel) => void }) {
  const store = usePanel();
  const model = useStore((s) => s.model);
  const changed = useStore((s) => s.items.slice(s.lastUserIndex()).some((i) => i.kind === "tool" && i.changed && !i.undone));
  // Members have no choice of model. And a message whose files are gone goes back into the
  // box to have them attached again, where a model picked here would be forgotten.
  const other = useStore((s) => !s.member && s.canResend());
  return (
    <>
      {changed && (
        <div className="changed flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2 text-[12.5px]">
          <Icon icon="mdi:alert-outline" size={18} className="flex-none text-warning" />
          {t("retry_changed")}
        </div>
      )}
      <Button variant="ghost" className="w-full justify-start gap-2 px-2.5 py-2 text-foreground" onClick={() => run()}>
        <Icon icon="mdi:refresh" className="flex-none text-primary" />
        <span className="flex-none">{t("retry_same")}</span>
        <span className="min-w-0 flex-1 overflow-hidden text-start font-mono text-[11.5px] text-ellipsis whitespace-nowrap text-muted-foreground">
          {model}
        </span>
      </Button>
      {other && <OtherModel run={run} />}
    </>
  );
}

function OtherModel({ run }: { run: (use: OneModel) => void }) {
  const store = usePanel();
  const providers = useStore((s) => s.info?.providers) ?? [];
  const [providerId, setProviderId] = useState(store.providerId);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(-1);
  useStore((s) => s.fetched); // the rows follow it; matchingModels() works it in
  const models = store.matchingModels(query, providerId);
  const shown = models.slice(0, MODEL_ROWS);
  const pick = (id: string) => id && run({ providerId, model: id });

  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-2">
      <div className="px-2.5 text-[12.5px] text-muted-foreground">{t("retry_other")}</div>
      {providers.length > 1 && (
        <NativeSelect
          aria-label={t("provider")}
          value={providerId}
          onChange={(e) => {
            setProviderId(e.target.value);
            setIndex(-1);
            void store.loadModels(e.target.value);
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      )}
      <Input
        role="combobox"
        aria-label={t("model")}
        aria-autocomplete="list"
        aria-expanded
        aria-controls="retry-models"
        aria-activedescendant={index >= 0 ? `retry-opt-${index}` : undefined}
        placeholder={t("model_search")}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onFocus={() => void store.loadModels(providerId)}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(e.target.value.trim() ? 0 : -1);
        }}
        onKeyDown={(e) => {
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && shown.length) {
            e.preventDefault();
            const next = index < 0 && e.key === "ArrowUp" ? shown.length - 1 : (index + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
            setIndex(next);
            store.host.shadowRoot?.getElementById(`retry-opt-${next}`)?.scrollIntoView({ block: "nearest" });
          } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            // a model the list does not have is taken as typed, as in the composer
            pick(shown[index]?.id ?? query.trim());
          }
        }}
      />
      <ul id="retry-models" role="listbox" aria-label={t("model")} className="max-h-[min(220px,30vh)] overflow-y-auto overscroll-contain text-[13px]">
        <ModelRows models={models} id="retry-opt" index={index} current="" searching={!!query.trim()} onPick={pick} />
      </ul>
    </div>
  );
}
