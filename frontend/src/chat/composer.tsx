// The message box, what is attached to the next message, and the pickers under it.
//
// It is assistant-ui's composer with one part swapped: the input. Theirs is a plain
// textarea, ours formats Markdown and names as they are typed (composer.ts), so the store
// copies the box's text into the runtime's composer on every change, and Send, Stop and
// the attachments are the library's.
//
// Editing a sent message uses this same box rather than assistant-ui's edit composer in
// the bubble: the box knows the @ names, takes files and keeps the draft typed before.
import { AttachmentPrimitive, ComposerPrimitive, QueueItemPrimitive, useAuiState } from "@assistant-ui/react";
import { type MouseEvent, useEffect } from "react";
import { Button, buttonVariants } from "../components/ui/button";
import { Input, NativeSelect } from "../components/ui/field";
import { Icon } from "../components/ui/icon";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import { fileOf, filesIn, photoOf, photosIn } from "./attachments";
import { MAX_FILES, MAX_PHOTOS } from "./files";
import { CHAT_MODES, chatModeName, fmtTokens, MEMBER_MODES, MODE_ICONS, MODEL_ROWS, modelPrice } from "./format";
import { usePanel, useStore } from "./hooks";
import { FileChip, removeButton } from "./parts";

/** A list that opens over the box: names for an @, or models. */
const LIST =
  "absolute right-2 bottom-[calc(100%+6px)] left-2 z-5 overflow-y-auto overscroll-contain rounded-[14px] border border-border bg-popover p-1.5 shadow-lg";
const PILL =
  "model-pill inline-flex h-8 max-w-full min-w-0 flex-[0_1_auto] items-center gap-0.5 overflow-hidden rounded-full bg-muted pr-1 pl-2 text-[12.5px] text-muted-foreground hover:bg-accent";
const IN_PILL =
  "min-w-0 overflow-hidden rounded-none border-0 bg-transparent px-0.5 py-1 text-[12.5px] text-ellipsis text-foreground focus:underline focus:decoration-primary focus:underline-offset-4 focus:ring-0";

/** Blank space in the box is the box: a click there puts the cursor in the text. The
 * library's own handler looks for the first textarea, which is the hidden one. */
function focusBox(e: MouseEvent, focus: () => void): void {
  if (e.button !== 0 || e.defaultPrevented) return;
  if ((e.target as Element).closest("button, input, label, select, ul, textarea, [contenteditable]")) return;
  e.preventDefault();
  focus();
}

export function Composer() {
  const store = usePanel();
  const dragging = useStore((s) => s.dragging);
  const placeholder = useStore((s) => s.placeholder());
  useEffect(() => store.input?.setPlaceholder(placeholder), [store, placeholder]);
  return (
    <footer className="relative flex-none px-[max(20px,calc((100%-780px)/2))] pt-2 pb-3.5">
      <ToNewest />
      <Offline />
      <Waiting />
      <PageChip />
      <ComposerPrimitive.Root
        className={cn(
          "composer relative flex flex-col rounded-[20px] border border-border bg-card p-2 pl-3 shadow-md transition-[border-color,box-shadow] duration-[120ms] focus-within:border-[color-mix(in_srgb,var(--primary)_60%,var(--border))] focus-within:shadow-[var(--elev-md),0_0_0_3px_var(--ring)]",
          dragging && "dragging border-primary shadow-[var(--elev-md),0_0_0_3px_var(--ring)]",
        )}
        onMouseDown={(e) => focusBox(e, () => store.input?.focus())}
      >
        <textarea rows={1} placeholder={placeholder} ref={store.mountBox} />
        <Mentions />
        <Attached />
        <Toolbar />
      </ComposerPrimitive.Root>
      <Meta />
    </footer>
  );
}

/** Shown once the person scrolled away from the newest message. assistant-ui has a button
 * for this too, but it goes by the library's own idea of the bottom, and following the
 * chat is the store's job here (see watchMessages). */
function ToNewest() {
  const store = usePanel();
  const away = useStore((s) => !s.stickToBottom && s.items.length > 0);
  if (!away) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      className="to-newest absolute -top-9 left-1/2 z-2 -translate-x-1/2 gap-1 rounded-full bg-card shadow-md hover:bg-card hover:brightness-95 narrow:py-1.5"
      onClick={() => store.toNewest()}
    >
      <Icon icon="mdi:arrow-down" size={16} />
      {t("to_newest")}
    </Button>
  );
}

function Offline() {
  const offline = useStore((s) => s.offline);
  // the region is always there: a screen reader announces changes in one, not a new one
  return (
    <div role="status">
      {offline && (
        <div className="offline mb-1.5 flex items-center gap-2 px-1.5 text-[13px] text-muted-foreground">
          <Icon icon="mdi:lan-disconnect" size={18} className="flex-none text-warning" />
          {t("reconnecting")}
        </div>
      )}
    </div>
  );
}

/** Messages typed during a reply. They go one by one as each reply ends. */
function Waiting() {
  const any = useStore((s) => s.queued.length > 0);
  if (!any) return null;
  return (
    <div className="queue mb-1.5 flex max-h-[30dvh] flex-col gap-1 overflow-y-auto" role="group" aria-label={t("queued")}>
      <ComposerPrimitive.Queue>
        {() => (
          <div className="queued flex items-center gap-2 rounded-xl border border-border bg-card py-1 pr-1.5 pl-3 text-[13.5px]">
            <Icon icon="mdi:clock-outline" size={16} className="flex-none text-muted-foreground" title={t("queue_waits")} />
            <QueueItemPrimitive.Text className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" />
            <QueueItemPrimitive.Remove
              className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "p-1 narrow:p-2")}
              title={t("queue_remove")}
              aria-label={t("queue_remove")}
            >
              <Icon icon="mdi:close" size={16} />
            </QueueItemPrimitive.Remove>
          </div>
        )}
      </ComposerPrimitive.Queue>
    </div>
  );
}

/** The page the floating chat sends with the next message; a click leaves it out. */
function PageChip() {
  const store = usePanel();
  const page = useStore((s) => s.page);
  const off = useStore((s) => s.pageOff);
  if (!page) return null;
  return (
    <button
      type="button"
      className={cn(
        "page-chip mb-1.5 ml-1 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border bg-primary-soft px-2.5 py-[3px] text-[0.85em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        off && "off bg-transparent text-muted-foreground",
      )}
      aria-pressed={!off}
      title={`${page.path}\n${t(off ? "page_chip_off" : "page_chip_on")}`}
      onClick={() => (store.pageOff = !off)}
    >
      <Icon icon={off ? "mdi:file-remove-outline" : "mdi:file-eye-outline"} />
      <span className={cn("overflow-hidden text-ellipsis whitespace-nowrap", off && "line-through")}>
        {t("page_chip", { page: page.summary })}
      </span>
    </button>
  );
}

function Mentions() {
  const store = usePanel();
  const list = useStore((s) => s.mentions);
  const at = useStore((s) => s.mentionIndex);
  if (!list.length) return null;
  return (
    <ul className={cn("mentions max-h-[280px]", LIST)} role="listbox">
      {list.map((m, i) => (
        <li
          key={i}
          role="option"
          aria-selected={i === at}
          className={cn(
            "flex cursor-pointer items-baseline gap-2.5 rounded-lg px-2.5 py-[7px]",
            i === at && "active bg-primary-soft",
          )}
          // mousedown, not click: the box keeps focus
          onMouseDown={(e) => {
            e.preventDefault();
            store.pickMention(m);
          }}
        >
          <span className="kind w-[4em] text-[11px] tracking-[0.04em] text-muted-foreground uppercase">{m.kind}</span>
          <span className="label flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{m.label}</span>
          <span className="detail font-mono text-[12px] text-muted-foreground">{m.detail}</span>
        </li>
      ))}
    </ul>
  );
}

function Attached() {
  const photos = useAuiState((s) => photosIn(s.composer.attachments).length);
  const files = useAuiState((s) => filesIn(s.composer.attachments).length);
  return (
    <>
      {photos > 0 && (
        <div className="attached flex flex-wrap gap-2 pt-1 pb-2">
          <ComposerPrimitive.Attachments>
            {({ attachment }) => {
              const photo = photoOf(attachment);
              return photo ? (
                <span className="relative">
                  <img
                    src={photo.url}
                    alt={t("photo_to_send")}
                    className="block size-[66px] rounded-[10px] border border-border object-cover"
                  />
                  <AttachmentPrimitive.Remove asChild>
                    {removeButton("", "absolute -top-2 -right-2 rounded-full border-border bg-card")}
                  </AttachmentPrimitive.Remove>
                </span>
              ) : null;
            }}
          </ComposerPrimitive.Attachments>
        </div>
      )}
      {files > 0 && (
        <div className="attached files flex flex-wrap gap-1.5 pt-1 pb-2">
          <ComposerPrimitive.Attachments>
            {({ attachment }) => {
              const file = fileOf(attachment);
              return file ? (
                <FileChip file={file}>
                  <AttachmentPrimitive.Remove asChild>{removeButton(file.name, "-mr-1")}</AttachmentPrimitive.Remove>
                </FileChip>
              ) : null;
            }}
          </ComposerPrimitive.Attachments>
        </div>
      )}
    </>
  );
}

function Toolbar() {
  const store = usePanel();
  const running = useStore((s) => s.running);
  const typed = useAuiState((s) => !s.composer.isEmpty);
  const member = useStore((s) => s.member);
  const mode = useStore((s) => s.chatMode);
  const full = useAuiState(
    (s) =>
      photosIn(s.composer.attachments).length >= MAX_PHOTOS && filesIn(s.composer.attachments).length >= MAX_FILES,
  );
  return (
    <div className="toolbar flex items-center gap-1.5">
      <label
        className="attach icon relative inline-flex flex-none cursor-pointer rounded-[10px] p-[7px] text-muted-foreground narrow:p-2 focus-within:bg-accent focus-within:text-foreground focus-within:outline-2 focus-within:outline-primary hover:bg-accent hover:text-foreground"
        title={t("attach_title")}
        hidden={full}
      >
        <Icon icon="mdi:paperclip" />
        {/* No accept filter: HA files often have no extension (.storage/*,
            home-assistant.log.1), and the type is decided from the bytes. Not the
            library's button either: it hands files over one by one, and the limits
            are for all of them together (store.addFiles). */}
        <input
          type="file"
          multiple
          className="absolute inset-0 w-full cursor-pointer opacity-0"
          aria-label={t("attach")}
          onChange={(e) => void store.onPick(e.currentTarget)}
        />
      </label>
      <label className={cn(PILL, "mode-pill max-[600px]:flex-none")} title={t("chat_mode_title")}>
        <Icon icon={MODE_ICONS[mode] ?? "mdi:shield-check-outline"} />
        <NativeSelect
          className={cn(IN_PILL, "max-w-[130px] max-[600px]:w-[80px] max-[600px]:min-w-[80px]")}
          aria-label={t("chat_mode")}
          value={mode}
          disabled={running}
          onChange={(e) => void store.pickMode(e.target.value)}
        >
          {(member ? MEMBER_MODES : CHAT_MODES).map((m) => (
            <option key={m} value={m}>
              {chatModeName(m)}
            </option>
          ))}
        </NativeSelect>
      </label>
      {/* on a phone Stop and Send together leave no room for it, and it is locked anyway */}
      {!member && <ModelPicker className={cn(running && typed && "narrow:hidden")} />}
      <span className="spacer flex-1" />
      {running && (
        <ComposerPrimitive.Cancel className={cn(SEND, "stop bg-foreground text-background")} title={t("stop")} aria-label={t("stop")}>
          <Icon icon="mdi:stop" />
        </ComposerPrimitive.Cancel>
      )}
      {(!running || typed) && (
        <ComposerPrimitive.Send
          className={cn(SEND, "disabled:cursor-default disabled:opacity-40 disabled:filter-none")}
          title={t(running ? "queue_send" : "send")}
          aria-label={t(running ? "queue_send" : "send")}
        >
          <Icon icon="mdi:arrow-up" />
        </ComposerPrimitive.Send>
      )}
    </div>
  );
}

const SEND = cn(buttonVariants(), "send size-[34px] narrow:size-9 flex-none rounded-full p-0 shadow-sm hover:brightness-110");

function ModelPicker({ className }: { className?: string }) {
  const store = usePanel();
  const running = useStore((s) => s.running);
  const providers = useStore((s) => s.info?.providers);
  const providerId = useStore((s) => s.providerId);
  const model = useStore((s) => s.model);
  const open = useStore((s) => s.modelOpen);
  const query = useStore((s) => s.modelQuery);
  const index = useStore((s) => s.modelIndex);
  const error = useStore((s) => s.modelError);
  const show = () => {
    store.modelQuery = "";
    store.modelIndex = -1;
    store.modelOpen = true;
  };
  // with one provider there is nothing to pick, and on a phone its name costs the room
  // the model needs
  const one = (providers?.length ?? 0) <= 1 && "max-[600px]:hidden";
  return (
    <>
      <label className={cn(PILL, one && "single", className)} title={error || t("provider_and_model")}>
        <Icon icon="mdi:creation-outline" />
        <NativeSelect
          className={cn(IN_PILL, "max-w-[140px] max-[600px]:max-w-[88px]", one)}
          aria-label={t("provider")}
          value={providerId}
          disabled={running}
          onChange={(e) => store.pickProvider(e.target.value)}
        >
          {providers?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
        <span className={cn("opacity-50", one)}>/</span>
        <Input
          ref={(el) => {
            store.modelInput = el;
          }}
          className={cn(
            IN_PILL,
            "model w-[174px] min-w-[76px] flex-[1_1_auto] max-[600px]:w-[124px] max-[600px]:min-w-[64px]",
          )}
          role="combobox"
          aria-label={t("model")}
          aria-autocomplete="list"
          aria-controls="model-list"
          aria-expanded={open}
          aria-activedescendant={open && index >= 0 ? `model-opt-${index}` : undefined}
          // While the list is open the box holds only the search, with the current model
          // shown greyed behind it. Selecting the model's text on focus instead does not
          // survive a click: the mouseup drops the selection, and typing then lands after
          // the old name ("stub-modeltub").
          placeholder={open && model ? model : t("model_search")}
          autoComplete="off"
          spellCheck={false}
          value={open ? query : model}
          disabled={running}
          onFocus={() => {
            void store.loadModels();
            show();
          }}
          onClick={() => {
            // after a pick the box keeps focus, so a click must reopen the list
            if (!open) show();
          }}
          onChange={(e) => {
            store.modelQuery = e.target.value;
            store.modelIndex = e.target.value.trim() ? 0 : -1;
            store.modelOpen = true;
          }}
          onKeyDown={(e) => store.modelKey(e)}
          onBlur={(e) => {
            // typed and left without picking: the text is the model
            if (store.modelOpen) store.pickModel(e.target.value.trim() || store.model);
          }}
        />
      </label>
      {open && <ModelList />}
    </>
  );
}

function ModelList() {
  const store = usePanel();
  // read so the list follows them; matchingModels() works them into the rows
  const query = useStore((s) => s.modelQuery);
  useStore((s) => s.fetched);
  useStore((s) => s.providerId);
  const index = useStore((s) => s.modelIndex);
  const current = useStore((s) => s.model);
  const models = store.matchingModels();
  const row = "flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2";
  const plain = cn(row, "cursor-default flex-wrap justify-between text-[11.5px] text-muted-foreground");
  return (
    <ul
      className={cn("models max-h-[min(360px,50vh)] text-[13px]", LIST)}
      id="model-list"
      role="listbox"
      aria-label={t("model")}
    >
      <li className={plain} role="presentation">
        <span>{t(query.trim() ? "models_found" : "models_suggested_first", { count: models.length })}</span>
        <span>{t("model_price_head")}</span>
      </li>
      {models.slice(0, MODEL_ROWS).map((m, i) => (
        <li
          key={m.id}
          id={`model-opt-${i}`}
          role="option"
          aria-selected={i === index}
          className={cn(row, "cursor-pointer", i === index && "active bg-primary-soft", m.id === current && "current")}
          // mousedown, not click: the box keeps focus, so the list stays put
          onMouseDown={(e) => {
            e.preventDefault();
            store.pickModel(m.id);
          }}
        >
          {m.suggested && <Icon icon="mdi:star-outline" className="flex-none text-primary" />}
          <span
            className={cn(
              "label min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap",
              m.id === current && "font-semibold",
            )}
          >
            {m.label}
            {m.label !== m.id && <span className="ml-2 font-mono text-[11.5px] text-muted-foreground">{m.id}</span>}
          </span>
          <span className="flex-none font-mono text-[11.5px] text-muted-foreground">{modelPrice(m)}</span>
        </li>
      ))}
      {models.length > MODEL_ROWS && (
        <li className={plain} role="presentation">
          {t("models_more", { count: models.length - MODEL_ROWS })}
        </li>
      )}
      {!models.length && (
        <li className={plain} role="presentation">
          {t("models_none")}
        </li>
      )}
    </ul>
  );
}

/** Under the box: what is being edited, and what the chat has used so far. */
function Meta() {
  const store = usePanel();
  const editing = useStore((s) => (s.editAt < 0 ? "" : s.editAt === s.lastUserIndex() ? "editing_last" : "editing_earlier"));
  const showUsage = useStore((s) => s.prefs.showUsage);
  const u = useStore((s) => s.usage);
  const cost = (v: number | null, digits: number) => (v == null ? t("cost_na") : `~$${v.toFixed(digits)}`);
  const parts = [
    t("usage_line", { input: fmtTokens(u.input + u.cache_read + u.cache_write), output: fmtTokens(u.output) }),
    ...(u.cache_read ? [t("usage_cached", { count: fmtTokens(u.cache_read) })] : []),
    cost(u.cost, (u.cost ?? 0) < 1 ? 4 : 2),
    ...(u.review
      ? [t("reviewer_usage", { tokens: fmtTokens(u.review.input + u.review.output), cost: cost(u.review.cost, 4) })]
      : []),
  ];
  return (
    <div className="mt-1.5 flex min-h-[18px] flex-wrap items-center gap-2 px-1.5 text-[12px] text-muted-foreground">
      {editing && (
        <span className="editing text-primary">
          {t(editing)}{" "}
          <Button variant="outline" size="sm" onClick={() => store.cancelEdit()}>
            {t("cancel")}
          </Button>
        </span>
      )}
      <span className="usage ml-auto whitespace-nowrap tabular-nums" hidden={!showUsage} title={t("usage_title")}>
        {parts.join(" \u00b7 ")}
      </span>
    </div>
  );
}
