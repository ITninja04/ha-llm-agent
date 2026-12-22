// Everything the panel knows and does: the open chat, its running reply, the chat list,
// the composer and the server calls. The components draw it and call it; nothing in here
// draws anything.
//
// It is one long imperative class because a chat turn is: send() sets a field and reads it
// back on the next line, and an event that arrives in between must see it. React state
// cannot do that (a set is visible only after the next render), so the fields here are
// plain ones that tell their readers when they change, and components read them with
// useStore() (hooks.ts).
//
// The chat itself runs on assistant-ui: runtime.tsx shows it these items as messages, and
// what is typed and attached goes through its composer.
import type { AssistantRuntime, Attachment } from "@assistant-ui/react";
import { flushSync } from "react-dom";
import { type ComposerBox, insideFence, makeBox } from "../composer";
import { type Key, loadedLanguage, loadLanguage, t, watchLanguage } from "../i18n";
import { errText } from "../lib/utils";
import { Mentions } from "../mentions";
import { type PageContext, currentSelection } from "../pagecontext";
import type {
  Answer,
  AttachedFile,
  ChatEvent,
  Conversation,
  ConvSummary,
  Hass,
  HassConnection,
  Info,
  Item,
  Mention,
  ModelSuggestion,
  Photo,
  Prefs,
  ProviderInfo,
  SavedPrompt,
  Usage,
} from "../types";
import { filesIn, fromFile, fromPhoto, photosIn } from "./attachments";
import {
  base64Length,
  fmtBytes,
  isPicture,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_PHOTOS,
  PAYLOAD_BUDGET,
  readFile,
  shrinkPhoto,
} from "./files";
import { copyText, findMentions, MEMBER_DOWNGRADED, MODEL_ROWS, slug, toItems, toMarkdown } from "./format";
import { lastConv, loadDraft, loadPrefs, pruneDrafts, rememberConv, saveDraft, savePrefs } from "./storage";

const EMPTY_USAGE: Usage = { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0 };

/** A message on its way out of the composer. */
export interface Outgoing {
  text: string;
  photos: Photo[];
  files: AttachedFile[];
  /** the person chose to go on past the spending cap */
  overCap?: boolean;
}

/** A model for one retry. */
export interface OneModel {
  providerId: string;
  model: string;
}

/** A message typed while a reply is still being written, waiting for its turn. */
export interface Queued {
  id: string;
  msg: Outgoing;
  /** the page the person was on when they typed it */
  page: PageContext | undefined;
}

/** What is sent as the message's text. The server needs some, and file names make a better
 * chat title than a placeholder. */
export function wordsOf(msg: Outgoing): string {
  const text = msg.text.trim();
  if (text) return text;
  if (msg.files.length) return `(${msg.files.map((f) => f.name).join(", ")})`;
  return msg.photos.length ? "(photo)" : "";
}

/** How often to ask which other chats are still working, while some are. */
const WORKING_POLL_MS = 5000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Fields that are not drawn. Every other field tells the components when it is set. */
const QUIET = new Set([
  "host",
  "runtime",
  "text",
  "input",
  "scroller",
  "picked",
  "gen",
  "attachGen",
  "newChats",
  "listening",
  "unsub",
  "unwatch",
  "started",
  "lastTop",
  "stepAt",
  "cutShort",
  "queueIds",
  "workingTimer",
  "renderTimer",
  "searchTimer",
  "mentionStart",
  "slash",
  "modelInput",
  "loadingModels",
  "subscribe",
  "onReady",
  "reloaded",
  "mountBox",
  "watchMessages",
]);

export class PanelStore {
  hass: Hass | undefined = undefined;
  narrow: boolean | undefined = undefined;
  /** Drawn inside the floating chat window (float.ts) rather than as HA's panel: the
   * narrow layout at any width, since the window is phone sized, and no HA menu button,
   * which would open HA's sidebar from inside a window on top of it. */
  embedded = false;
  /** The page the person is on, set by the floating chat. The full panel at /llm-agent
   * never sets it, so it shows no page chip. */
  page: PageContext | undefined = undefined;
  /** The page chip switched off for the next messages. On again when the page changes. */
  pageOff = false;
  /** The language of the words on screen. */
  language = loadedLanguage();

  info: Info | undefined = undefined;
  loadError = "";
  convs: ConvSummary[] = [];
  query = "";
  hits: ConvSummary[] | null = null;
  convId: string | null = null;
  /** What the runtime calls the open chat. A new chat gets its real id while its first
   * reply is already streaming; telling the runtime then would be a switch to another
   * chat, which drops the reply's rows, so the key stays what it was. */
  threadKey = "new-0";
  chatTitle = "New chat";
  items: Item[] = [];
  usage: Usage = EMPTY_USAGE;
  running = false;
  /** Messages waiting for the running reply to end. Kept here and not in assistant-ui's
   * own queue, because the store is what knows when a reply ended and how. */
  queued: readonly Queued[] = [];
  /** Chats the server is still working on. */
  working: readonly string[] = [];
  /** Read out by screen readers: replies finished, approvals waiting, errors. */
  announce = "";
  /** Index in `items` of the sent message being edited, or -1. */
  editAt = -1;
  /** Files are being dragged over the panel. */
  dragging = false;
  providerId = "";
  model = "";
  /** Models fetched from each provider, loaded the first time the model box is used. */
  fetched: Record<string, ModelSuggestion[]> = {};
  modelError = "";
  /** The model picker's list is open, what is typed in it, and the highlighted row. */
  modelOpen = false;
  modelQuery = "";
  modelIndex = -1;
  /** The chat's approval mode from the mode picker; "" follows the Settings mode, which
   * is where every new chat starts. */
  mode = "";
  /** The mode Run plan goes back to after planning (null: Auto). */
  modeBefore: string | null = null;
  mentions: Mention[] = [];
  mentionIndex = 0;
  /** The person's own requests for the "/" menu. */
  prompts: readonly SavedPrompt[] = [];
  prefs: Prefs = loadPrefs();
  showList = false;
  showPrefs = false;
  /** The integration's own settings (its options flow), drawn over the panel. */
  showSettings = false;
  /** A view in the chat's place: Changes, Notes, Usage or Prompts, named by `view`. One flag for
   * all, so everything that hides the composer for Changes covers the others too. */
  showChanges = false;
  view: "changes" | "notes" | "usage" | "prompts" = "changes";

  /** Set by runtime.tsx when it makes the assistant-ui runtime. */
  runtime: AssistantRuntime | undefined = undefined;
  /** The "/" menu, while it is on screen (slash.tsx). It needs to hear of each key press
   * and of where the caret is. */
  slash:
    | (() =>
        | {
            handleKeyDown(e: KeyboardEvent): boolean;
            setCursorPosition(at: number): void;
            close(): void;
          }
        | undefined)
    | undefined = undefined;
  /** The composer's text with ids, so a box made anew gets it back. */
  text = "";
  /** The chat box: the Markdown editor, or the textarea when the editor cannot start. */
  input: ComposerBox | undefined = undefined;
  modelInput: HTMLInputElement | null = null;
  /** @Name labels in the composer and the exact ids they stand for (see mentions.ts). */
  private picked = new Mentions();
  private scroller: HTMLElement | undefined = undefined;
  /** Follow the newest message. Off once the person scrolls up. */
  stickToBottom = true;
  /** When the step being worked on began, or 0 when this panel did not see it begin. */
  stepAt = 0;
  /** The running reply was stopped or failed, so what is queued is not sent after it. */
  private cutShort = false;
  private queueIds = 0;
  private workingTimer: number | undefined = undefined;
  private lastTop = 0;
  private mentionStart = -1;
  private searchTimer: number | undefined = undefined;
  private renderTimer: number | undefined = undefined;
  private loadingModels = new Set<string>();
  /** Bumped whenever the draft attachments are cleared, so a photo or file still being
   * read then is thrown away instead of reappearing. */
  private attachGen = 0;
  private newChats = 0;
  private gen = 0;
  private listening: HassConnection | undefined = undefined;
  private unsub: (() => Promise<void>) | undefined = undefined;
  private unwatch: (() => void) | undefined = undefined;
  private started = false;

  constructor(readonly host: HTMLElement) {
    const readers = new Set<() => void>();
    this.subscribe = (cb) => {
      readers.add(cb);
      return () => readers.delete(cb);
    };
    for (const key of Object.keys(this)) {
      if (QUIET.has(key)) continue;
      let v = (this as Record<string, unknown>)[key];
      Object.defineProperty(this, key, {
        get: () => v,
        set: (next: unknown) => {
          if (Object.is(next, v)) return;
          v = next;
          for (const cb of [...readers]) cb();
        },
      });
    }
  }

  /** Call `cb` after any drawn field changes. */
  readonly subscribe: (cb: () => void) => () => void;

  /** The phone layout: chats behind a button, the composer without the keys hint. */
  get slim(): boolean {
    return !!this.narrow || this.embedded;
  }

  get ws(): HassConnection {
    return this.hass!.connection;
  }

  // ---- life ------------------------------------------------------------------

  /** HA replaces hass on every state change in the house. The first one starts the panel. */
  setHass(hass: Hass | undefined): void {
    const was = this.hass?.locale?.language;
    this.hass = hass;
    this.start();
    // the language changed in the profile: the words follow (start() loads the first)
    if (was !== undefined && hass?.locale?.language !== was) void loadLanguage(hass?.locale?.language);
  }

  setPage(now: PageContext | undefined): void {
    const old = this.page;
    if (old?.path !== now?.path || old?.summary !== now?.summary) this.pageOff = false;
    this.page = now;
  }

  connected(): void {
    this.unwatch ??= watchLanguage(() => (this.language = loadedLanguage()));
    this.language = loadedLanguage();
    this.start();
  }

  private start(): void {
    if (!this.hass || this.started || !this.host.isConnected) return;
    this.started = true;
    queueMicrotask(() => void this.init());
  }

  /** The panel left the page. What it shows is kept, in case it comes back; what would
   * hold on to it from outside (the socket, the words, an open settings flow) is let go. */
  disconnected(): void {
    this.returnQueued();
    this.listening?.removeEventListener?.("ready", this.onReady);
    clearTimeout(this.workingTimer);
    this.workingTimer = undefined;
    this.listening = undefined;
    this.unwatch?.();
    this.unwatch = undefined;
    this.showSettings = false;
    this.showPrefs = false;
    void this.detach();
    this.started = false;
  }

  /** Ref for the composer's textarea: puts the box that formats it in its place. */
  readonly mountBox = (ta: HTMLTextAreaElement | null): (() => void) | undefined => {
    if (!ta) return undefined;
    const box = makeBox(ta, {
      onKey: (ev) => this.onKey(ev),
      onChange: () => this.onInput(),
      onPaste: (ev) => void this.onPaste(ev),
      onBlur: () =>
        // close the list unless focus came back (a pick by mouse refocuses the box)
        setTimeout(() => {
          if (this.host.shadowRoot!.activeElement !== this.input?.el) {
            this.mentions = [];
            this.slash?.()?.close();
          }
        }, 150),
    });
    this.input = box;
    if (this.text) this.setText(this.text);
    return () => {
      box.destroy();
      if (this.input === box) this.input = undefined;
    };
  };

  /** Ref for the message list: follow the newest message and add copy buttons to new code
   * blocks.
   *
   * A mutation observer on the whole shadow root runs as a microtask right after any
   * change to the panel's DOM, so in the same task as the change. A resize observer alone
   * is too late: when the composer grows, Chrome's scroll anchoring fires a scroll event
   * before resize observers run, and that event turns stickToBottom off (measured in CI,
   * 2026-11-21). The resize observer stays for what changes size with no DOM change of
   * ours: an icon or a picture loading inside a row. The runtime's own auto-scroll is off
   * for the same reason: it measures with a resize observer. */
  readonly watchMessages = (el: HTMLElement | null): (() => void) | undefined => {
    if (!el) return undefined;
    this.scroller = el;
    const follow = () => {
      if (this.stickToBottom) el.scrollTop = el.scrollHeight;
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(el);
    let rows = new Set<Element>();
    const changes = new MutationObserver(() => {
      const now = new Set(el.querySelectorAll(".row, .notice, .welcome"));
      for (const row of rows) if (!now.has(row)) sizes.unobserve(row);
      for (const row of now) if (!rows.has(row)) sizes.observe(row);
      rows = now;
      follow();
      this.addCopyButtons();
    });
    changes.observe(this.host.shadowRoot!, { childList: true, subtree: true, characterData: true, attributes: true });
    follow();
    return () => {
      sizes.disconnect();
      changes.disconnect();
      if (this.scroller === el) this.scroller = undefined;
    };
  };

  applyPrefs(): void {
    const p = this.prefs;
    if (p.theme === "auto") this.host.removeAttribute("data-theme");
    else this.host.setAttribute("data-theme", p.theme);
    if (p.size === "normal") this.host.removeAttribute("data-size");
    else this.host.setAttribute("data-size", p.size);
    this.host.toggleAttribute("data-compact", p.compact);
  }

  setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
    this.prefs = { ...this.prefs, [key]: value };
    savePrefs(this.prefs);
    this.applyPrefs();
  }

  /** Make the current provider and model this user's default for new chats (or clear it). */
  async setMyDefault(clear = false): Promise<void> {
    const res = await this.ws.sendMessagePromise<{
      my_default: Info["my_default"];
    }>({
      type: "llm_agent/my_default",
      provider_id: clear ? null : this.providerId,
      model: clear ? "" : this.model,
    });
    if (this.info) this.info = { ...this.info, my_default: res.my_default };
  }

  /** Provider and model for a new chat: the user's own default if it still exists. */
  startModel(): void {
    const mine = this.info?.my_default;
    const p =
      (mine && this.info?.providers.find((x) => x.id === mine.provider_id)) ||
      this.info?.providers[0];
    if (!p) return;
    this.providerId = p.id;
    this.model =
      mine && mine.provider_id === p.id && mine.model
        ? mine.model
        : p.default_model;
  }

  /** The page to send with a message: the chip's page with the latest selection, or
   * nothing when the chip is off or there is no page. */
  pageToSend(): PageContext | undefined {
    const page = this.page;
    if (!page || this.pageOff) return undefined;
    const selection = currentSelection();
    const details = { ...page.details };
    if (selection) details.selection = selection;
    else delete details.selection;
    return { ...page, details };
  }

  /** Copy buttons on code blocks in finished replies (the model's YAML is often pasted). */
  addCopyButtons(): void {
    if (!this.scroller) return;
    for (const pre of this.scroller.querySelectorAll<HTMLPreElement>(
      ".md pre:not([data-copy])",
    )) {
      pre.dataset.copy = "1";
      const btn = document.createElement("button");
      btn.className = "copy";
      btn.type = "button";
      btn.textContent = t("copy");
      btn.addEventListener("click", async () => {
        const code = pre.querySelector("code") ?? pre;
        btn.textContent = t((await copyText(code.textContent ?? "")) ? "copied" : "copy_failed");
        setTimeout(() => (btn.textContent = t("copy")), 1500);
      });
      pre.prepend(btn);
    }
  }

  /** Copy a reply's Markdown source, and say so to a screen reader. */
  async copy(text: string): Promise<boolean> {
    const ok = await copyText(text);
    this.announce = t(ok ? "copied" : "copy_failed");
    return ok;
  }

  /** After the socket reconnects, subscriptions are gone (sends are never resent), so
   * read the open chat again: it reattaches if the reply is still going. */
  readonly onReady = (): void => {
    if (this.running && this.convId) void this.open(this.convId).catch(() => undefined);
  };

  async init(): Promise<void> {
    this.listening = this.ws;
    this.ws.addEventListener?.("ready", this.onReady);
    await loadLanguage(this.hass?.locale?.language);
    try {
      this.info = await this.ws.sendMessagePromise<Info>({
        type: "llm_agent/info",
      });
      this.loadError = "";
    } catch (err) {
      this.loadError = (err as { message?: string }).message ?? String(err);
      return;
    }
    this.applyPrefs();
    if (!this.providerId) this.startModel();
    // the menu without them is still a menu
    void this.ws
      .sendMessagePromise<SavedPrompt[]>({ type: "llm_agent/prompts" })
      .then((prompts) => (this.prompts = prompts))
      .catch(() => undefined);
    await this.refreshList();
    // Coming back to the panel reopens the chat that was open last time.
    const last = this.convId ?? lastConv();
    if (last && this.convs.some((c) => c.id === last)) {
      try {
        await this.open(last);
      } catch {
        rememberConv(null);
      }
    }
    if (!this.convId) {
      flushSync(() => undefined); // the load error, if one was up, gives way to the composer first
      this.setText(loadDraft(this.draftKey, null));
    }
  }

  async refreshList(): Promise<void> {
    this.convs = await this.ws.sendMessagePromise<ConvSummary[]>({
      type: "llm_agent/conversations/list",
    });
    pruneDrafts(this.draftKey, this.convs);
    void this.readWorking();
  }

  /** Which chats are being worked on. Nothing tells the panel when another chat's reply
   * ends, so while there is one it asks again, and reads the list once more at the end:
   * the chat may have a title by then. */
  private async readWorking(): Promise<void> {
    let running: string[];
    try {
      ({ running } = await this.ws.sendMessagePromise<Info>({ type: "llm_agent/info" }));
    } catch {
      return;
    }
    this.setWorking(running);
  }

  private setWorking(running: string[]): void {
    const others = (ids: readonly string[]) => ids.filter((id) => id !== this.convId);
    const ended = others(this.working).some((id) => !running.includes(id));
    if (running.join() !== this.working.join()) this.working = running;
    clearTimeout(this.workingTimer);
    this.workingTimer = undefined;
    if (ended) void this.refreshList().catch(() => undefined);
    else if (others(running).length && this.started)
      this.workingTimer = window.setTimeout(() => void this.readWorking(), WORKING_POLL_MS);
  }

  isWorking(id: string): boolean {
    return id === this.convId ? this.running : this.working.includes(id);
  }

  async renameConv(id: string, title: string): Promise<void> {
    const name = title.trim();
    if (!name || name === this.convs.find((c) => c.id === id)?.title) return;
    try {
      await this.ws.sendMessagePromise({
        type: "llm_agent/conversations/rename",
        conversation_id: id,
        title: name,
      });
    } catch (err) {
      this.push({ kind: "notice", text: errText(err), error: true });
      return;
    }
    const named = (c: ConvSummary) => (c.id === id ? { ...c, title: name } : c);
    this.convs = this.convs.map(named);
    if (this.hits) this.hits = this.hits.map(named);
    if (id === this.convId) this.chatTitle = name;
  }

  /** Drafts are kept per Home Assistant user, so people sharing a browser don't see
   * (or prune) each other's. */
  get draftKey(): string {
    return `llm-agent-drafts-${this.hass?.user?.id ?? ""}`;
  }

  /** Put text in the composer. It is saved as this chat's draft, except while a sent
   * message is being edited: Cancel then brings the real draft back. */
  setText(text: string): void {
    const ta = this.input;
    if (!ta) return;
    const shown = this.picked.show(text, this.hass);
    ta.setMentions(this.picked.labels());
    ta.value = shown;
    this.stored(text);
  }

  /** The composer's text with each @Name back to its id, as it is sent and stored. */
  get composed(): string {
    return this.picked.expand(this.input?.value ?? "");
  }

  /** `text` is what the composer holds now, ids and all. The runtime's composer is told
   * too: its Send button and what it sends follow this text. */
  stored(text: string): void {
    this.text = text;
    this.runtime?.thread.composer.setText(text);
    this.input?.fit();
    if (this.editAt < 0) saveDraft(this.draftKey, this.convId, text);
  }

  /** Back to the composer after sending and when a reply ends. Not on touch screens,
   * where focusing opens the keyboard over the reply, and not away from another field
   * (an approval note) the person is typing in. */
  focusComposer(): void {
    const active = this.host.shadowRoot!.activeElement;
    if (matchMedia("(pointer: coarse)").matches) return;
    if (active && active !== this.input?.el && active.tagName !== "BUTTON") return;
    this.input?.focus();
  }

  /** A household member (not an admin): a simpler panel, the server enforces the limits. */
  get member(): boolean {
    return this.info?.is_admin === false;
  }

  /** May change the integration's settings: HA's flow API refuses everyone else, the
   * check here only keeps members from seeing entries that would fail for them. */
  get admin(): boolean {
    return !this.member && !!this.hass?.user?.is_admin;
  }

  /** A settings save reloaded the integration: providers, models and limits may have
   * changed, and a reply that was running was stopped by the reload. */
  readonly reloaded = async (): Promise<void> => {
    try {
      this.info = await this.ws.sendMessagePromise<Info>({ type: "llm_agent/info" });
    } catch {
      return;
    }
    if (!this.provider) this.startModel();
    await this.refreshList();
    if (this.convId) await this.open(this.convId).catch(() => undefined);
  };

  get provider(): ProviderInfo | undefined {
    return this.info?.providers.find((p) => p.id === this.providerId);
  }

  // ---- conversations -------------------------------------------------------

  /** End the current view's subscription. Returns the new view's generation: anything
   * still on its way for an older one is dropped. */
  async detach(): Promise<number> {
    const gen = ++this.gen;
    const unsub = this.unsub;
    this.unsub = undefined;
    if (unsub) {
      try {
        await unsub();
      } catch {
        /* socket already closed */
      }
    }
    return gen;
  }

  /** Photos and files waiting to go with the next message. They live in the runtime's
   * composer, which sends them with the text. */
  get waiting(): readonly Attachment[] {
    return this.runtime?.thread.composer.getState().attachments ?? [];
  }

  attach(photos: readonly Photo[], files: readonly AttachedFile[]): void {
    const composer = this.runtime?.thread.composer;
    for (const p of photos) void composer?.addAttachment(fromPhoto(p));
    for (const f of files) void composer?.addAttachment(fromFile(f));
  }

  clearAttachments(): void {
    void this.runtime?.thread.composer.clearAttachments();
    this.attachGen++;
  }

  newChat(): void {
    this.returnQueued();
    this.stickToBottom = true;
    this.showChanges = false;
    this.editAt = -1;
    this.clearAttachments();
    void this.detach();
    this.convId = null;
    this.threadKey = `new-${++this.newChats}`;
    rememberConv(null);
    void this.readWorking(); // the chat just left may still be at it
    this.chatTitle = "New chat";
    this.items = [];
    this.usage = EMPTY_USAGE;
    this.running = false;
    this.showList = false;
    this.mode = "";
    this.modeBefore = null;
    this.startModel();
    this.setText(loadDraft(this.draftKey, null));
    this.input?.focus();
  }

  async open(id: string, retried = false): Promise<void> {
    // left behind with the chat it was typed for, as its draft
    if (id !== this.convId) this.returnQueued();
    this.showChanges = false;
    const gen = await this.detach();
    if (gen !== this.gen) return; // a newer open started while the old one ended
    this.showList = false;
    this.editAt = -1;
    this.clearAttachments();
    const conv = await this.ws.sendMessagePromise<Conversation>({
      type: "llm_agent/conversations/get",
      conversation_id: id,
    });
    if (gen !== this.gen) return; // another chat was opened meanwhile
    if (conv.id !== this.convId) this.threadKey = conv.id;
    this.convId = conv.id;
    rememberConv(conv.id);
    this.setText(loadDraft(this.draftKey, conv.id));
    this.chatTitle = conv.title;
    this.usage = conv.usage;
    this.providerId = conv.provider_id;
    this.model = conv.model;
    this.mode = conv.mode ?? "";
    this.modeBefore = conv.mode_before_plan ?? null;
    this.items = toItems(conv.messages);
    if (conv.stopped && conv.stopped_text)
      this.items = [...this.items, {
        kind: "notice",
        text: conv.stopped_text,
        stop: conv.stopped,
      }];
    this.running = false;
    this.stickToBottom = true;
    const info = await this.ws.sendMessagePromise<Info>({
      type: "llm_agent/info",
    });
    if (gen !== this.gen) return;
    this.setWorking(info.running);
    if (!info.running.includes(id)) {
      // the reply ended while the connection was down
      this.cutShort = !!conv.stopped;
      this.afterReply();
      return;
    }
    this.running = true;
    this.cutShort = false;
    this.stepAt = 0;
    this.items = [...this.items, { kind: "assistant", text: "" }];
    let unsub: () => Promise<void>;
    try {
      unsub = await this.ws.subscribeMessage<ChatEvent>(
        (e) => {
          if (gen === this.gen) this.onEvent(e);
        },
        { type: "llm_agent/attach", conversation_id: id },
      );
    } catch {
      // it finished between reading the chat and attaching: read it again
      if (gen === this.gen && !retried) await this.open(id, true);
      else if (gen === this.gen) {
        this.running = false;
        this.returnQueued();
      }
      return;
    }
    this.keepOrDrop(gen, unsub);
  }

  /** Install a subscription only if its view is still current; otherwise end it. */
  keepOrDrop(gen: number, unsub: () => Promise<void>): void {
    if (gen === this.gen) this.unsub = unsub;
    else void unsub().catch(() => undefined);
  }

  async removeConv(id: string): Promise<void> {
    if (!confirm(t("confirm_delete"))) return;
    await this.ws.sendMessagePromise({
      type: "llm_agent/conversations/delete",
      conversation_id: id,
    });
    if (id === this.convId) this.newChat();
    await this.refreshList();
  }

  // ---- sending -------------------------------------------------------------

  lastUserIndex(): number {
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].kind === "user") return i;
    }
    return -1;
  }

  /** Hand the composer to the runtime, which takes its text and attachments as one message
   * and calls send() below (onNew in runtime.tsx). */
  submit(overCap = false): void {
    const composer = this.runtime?.thread.composer;
    if (!composer) return;
    composer.setText(this.composed);
    composer.setRunConfig(overCap ? { custom: { overCap } } : {});
    composer.send();
    composer.setRunConfig({});
  }

  /** Send a message from the composer. While an earlier message is being edited, the new
   * one replaces it and everything after it. */
  async send(msg: Outgoing): Promise<void> {
    const text = wordsOf(msg);
    if (!text || this.running) return;
    await this.post({ ...msg, text, page: this.pageToSend() }, this.editAt, true);
  }

  /** What the composer sends: straight out, or behind the reply that is still being
   * written. The server takes one message at a time (it answers "busy" to a second). */
  async take(msg: Outgoing): Promise<void> {
    if (!this.running && !this.queued.length) return this.send(msg);
    if (!wordsOf(msg)) return;
    this.queued = [...this.queued, { id: `q${++this.queueIds}`, msg, page: this.pageToSend() }];
    this.clearAttachments();
    this.setText("");
    this.focusComposer();
  }

  unqueue(id: string): void {
    this.queued = this.queued.filter((q) => q.id !== id);
  }

  /** A reply ended: the next message goes, unless the reply was stopped or failed. Then
   * the person decides, and what they typed is back in the box. */
  private afterReply(): void {
    if (!this.queued.length) return;
    if (this.cutShort) this.returnQueued();
    else void this.sendQueued();
  }

  /** The server says a reply is done a moment before it lets go of the chat (its last
   * check runs after that), and refuses a message until then. */
  private async sendQueued(): Promise<void> {
    const gen = this.gen;
    try {
      for (let tries = 0; ; tries++) {
        const { running } = await this.ws.sendMessagePromise<Info>({ type: "llm_agent/info" });
        if (gen !== this.gen || this.running) return;
        if (!this.convId || !running.includes(this.convId)) break;
        if (tries >= 100) return this.returnQueued();
        await sleep(300);
        if (gen !== this.gen || this.running) return;
      }
    } catch {
      if (gen === this.gen) this.returnQueued();
      return;
    }
    const [next, ...rest] = this.queued;
    if (!next) return;
    this.queued = rest;
    const sent = await this.post({ ...next.msg, text: wordsOf(next.msg), page: next.page }, -1, false);
    if (sent) return;
    // refused: nothing typed may be lost
    this.queued = [next, ...this.queued];
    this.returnQueued();
  }

  /** Put what is queued back in the box, before what is typed there now. */
  private returnQueued(): void {
    const back = this.queued;
    if (!back.length) return;
    this.queued = [];
    const text = [...back.map((q) => q.msg.text), this.text].filter((s) => s.trim()).join("\n\n");
    if (this.input) this.setText(text);
    else {
      this.text = text;
      saveDraft(this.draftKey, this.convId, text);
    }
    const photos = back.flatMap((q) => q.msg.photos);
    const files = back.flatMap((q) => q.msg.files);
    const fitPhotos = photos.slice(0, Math.max(0, MAX_PHOTOS - photosIn(this.waiting).length));
    const fitFiles = files.slice(0, Math.max(0, MAX_FILES - filesIn(this.waiting).length));
    this.attach(fitPhotos, fitFiles);
    if (fitPhotos.length < photos.length) this.photosNotKept();
    if (fitFiles.length < files.length) this.push({ kind: "notice", text: t("files_not_kept") });
  }

  /** Where Retry is offered: the last text of the last reply, or the message itself when
   * it got no text back. -1 while nothing can be retried. */
  retryAt(): number {
    if (!this.convId || this.running || this.queued.length) return -1;
    const sent = this.lastUserIndex();
    for (let i = this.items.length - 1; i > sent; i--) {
      const item = this.items[i]!;
      if (item.kind === "assistant" && item.text) return i;
    }
    return sent;
  }

  /** Whether the last message can go again as it was, with its photos and files. */
  canResend(): boolean {
    const sent = this.items[this.lastUserIndex()];
    return sent?.kind === "user" && !(sent.photos && !sent.images) && !sent.files?.some((f) => !f.data);
  }

  /** Run the last message again; its reply is replaced. `use`: a model for this once, which
   * leaves the chat's own as it is. */
  async retry(use?: OneModel): Promise<void> {
    const at = this.lastUserIndex();
    const prev = this.items[at];
    if (prev?.kind !== "user" || !prev.text || this.running || this.queued.length) return;
    if (!this.canResend()) {
      // its photos or files weren't kept: let the person attach them again rather
      // than silently replacing the answer with one that never saw them
      this.edit(at);
      return;
    }
    await this.post(
      {
        text: prev.text,
        photos: prev.images ?? [],
        files: prev.files ?? [],
        // the same question about the same page
        page: prev.pageData ?? this.pageToSend(),
      },
      at,
      false,
      use,
    );
  }

  /** `at` is the index of the sent message this one replaces, or -1. Replacing the last
   * message is one step with the send; replacing an earlier one first cuts the saved chat
   * there (llm_agent/conversations/truncate). `typed`: it came from the composer, which
   * gets it back if the server refuses it. True when the server took it. */
  private async post(
    msg: Outgoing & { page: PageContext | undefined },
    at: number,
    typed: boolean,
    use?: OneModel,
  ): Promise<boolean> {
    const { text, photos, files, page } = msg;
    const draft = this.composed;
    const putBack = () => {
      if (!typed) return;
      this.setText(draft);
      this.attach(photos, files);
    };
    // the chat command rewinds the last message itself, in the same step as the send
    const rewind = at >= 0 && at === this.lastUserIndex();
    const gen = this.gen;
    const kept = at >= 0 ? this.items.slice(0, at) : this.items;
    if (at >= 0 && !rewind) {
      try {
        await this.ws.sendMessagePromise({
          type: "llm_agent/conversations/truncate",
          conversation_id: this.convId,
          index: kept.filter((i) => i.kind === "user").length,
        });
      } catch (err) {
        putBack();
        this.push({ kind: "notice", text: errText(err), error: true });
        return false;
      }
      if (gen !== this.gen) return true;
    }
    // to put back if the server refuses the message; a cut chat stays cut
    const before = {
      items: at >= 0 && !rewind ? kept : this.items,
      editAt: rewind ? this.editAt : -1,
    };
    const wasEditing = this.editAt >= 0;
    this.editAt = -1;
    if (typed) {
      this.clearAttachments();
      // after an edit, the draft typed before it comes back
      this.setText(wasEditing ? loadDraft(this.draftKey, this.convId) : "");
      this.focusComposer();
    }
    this.items = [
      ...kept,
      {
        kind: "user",
        text,
        images: photos.length ? photos : undefined,
        files: files.length ? files : undefined,
        page: page?.summary,
        pageData: page,
      },
      { kind: "assistant", text: "" },
    ];
    this.running = true;
    this.cutShort = false;
    this.stepAt = Date.now();
    this.announce = "";
    // a queued message goes out by itself, and must not pull someone down who is reading
    if (typed || at >= 0) this.stickToBottom = true;
    try {
      const unsub = await this.ws.subscribeMessage<
        ChatEvent | { type: "conversation"; conversation_id: string; title: string }
      >(
        (e) => {
          if (gen !== this.gen) return;
          if (e.type === "conversation") {
            // the chat's real id, never guessed from the list (another tab may add one)
            if (!this.convId) {
              this.convId = e.conversation_id;
              this.chatTitle = e.title || text.slice(0, 60);
              rememberConv(this.convId);
            }
            return;
          }
          this.onEvent(e as ChatEvent);
        },
        {
          type: "llm_agent/chat",
          text,
          conversation_id: this.convId,
          provider_id: use?.providerId ?? (this.providerId || undefined),
          model: use?.model ?? (this.model || undefined),
          once: use ? true : undefined,
          mode: this.mode || undefined,
          rewind: rewind || undefined,
          over_cap: msg.overCap || undefined,
          language: this.hass?.locale?.language || undefined,
          images: photos.length ? photos.map(({ media_type, data }) => ({ media_type, data })) : undefined,
          files: files.length ? files.map(({ name, data }) => ({ name, data })) : undefined,
          page,
        },
        // a reconnect must never send the message again
        { resubscribe: false },
      );
      this.keepOrDrop(gen, unsub);
    } catch (err) {
      if (gen !== this.gen) return true; // the user has moved on; this chat isn't shown
      this.running = false;
      this.items = before.items;
      this.editAt = before.editAt;
      putBack();
      this.push({ kind: "notice", text: errText(err), error: true });
      return false;
    }
    await this.refreshList().catch(() => undefined);
    return true;
  }

  onEvent(e: ChatEvent): void {
    // Text still waiting for its timer is drawn first. Any other event may put a new item
    // after it, and the timer redraws only the last one: the text would never show.
    if (e.type !== "delta") this.drawText();
    switch (e.type) {
      case "delta": {
        const last = this.items[this.items.length - 1];
        if (last?.kind === "assistant") {
          last.text += e.text;
        } else {
          this.items = [...this.items, { kind: "assistant", text: e.text }];
        }
        this.scheduleRender();
        return;
      }
      case "tool_start":
        this.stepAt = Date.now();
        this.push({
          kind: "tool",
          id: e.call_id,
          name: e.name,
          args: e.args,
          status: "running",
        });
        return;
      case "approval":
        this.patchTool(
          e.call_id,
          {
            status: "waiting",
            approval: {
              summary: e.summary,
              reason: e.reason,
              risky: e.risky,
              diff: e.diff,
              phoneOnly: e.phone_only,
              phone: e.phone,
            },
          },
          {
            kind: "tool",
            id: e.call_id,
            name: e.name,
            args: e.args,
            status: "waiting",
          },
        );
        this.announce = e.phone_only
          ? t("announce_phone")
          : t("announce_approval");
        return;
      case "question":
        this.patchTool(
          e.call_id,
          { status: "waiting", question: e.question },
          { kind: "tool", id: e.call_id, name: "ask_user", args: {}, status: "waiting" },
        );
        this.announce = t("announce_question", { question: e.question.question });
        return;
      case "review_start":
        this.patchTool(e.call_id, { reviewing: true });
        return;
      case "review":
        this.patchTool(e.call_id, {
          reviewing: false,
          review: { decision: e.decision, reason: e.reason, model: e.model },
        });
        return;
      case "tool_result":
        this.stepAt = Date.now();
        this.patchTool(e.call_id, {
          ...(e.review ? { review: e.review } : {}),
          ...(e.image?.startsWith("data:image/") ? { image: e.image } : {}),
          status: e.ok ? "ok" : "error",
          summary: e.summary,
          preview: e.preview,
          snapshotId: e.snapshot_id,
          changed: e.changed,
          approval: undefined,
          ...(e.question ? { question: e.question } : {}),
          ...(e.sources ? { sources: e.sources } : {}),
        });
        // the model writes its next text after the tools
        this.push({ kind: "assistant", text: "" });
        return;
      case "usage":
        this.usage = e.usage;
        return;
      case "notice":
        if (e.stop) this.cutShort = true;
        this.push({ kind: "notice", text: e.text, stop: e.stop, detail: e.detail, quiet: e.quiet });
        // the reply goes on after one of these, so what shows it is thinking stays
        if (e.quiet !== undefined) this.push({ kind: "assistant", text: "" });
        return;
      case "error":
        this.cutShort = true;
        this.push({ kind: "notice", text: e.message, error: true });
        this.announce = t("announce_error");
        return;
      case "done":
        this.usage = e.usage;
        this.running = false;
        // The log region reads the reply itself; this only marks the end.
        this.announce = t("announce_done");
        this.items = this.items.filter(
          (i) => !(i.kind === "assistant" && !i.text),
        );
        // Stopped while a card waited: no result comes for it, and nobody takes its answer.
        this.items = this.items.map((i) =>
          i.kind === "tool" && (i.status === "waiting" || i.status === "running")
            ? { ...i, status: "error", approval: undefined, question: undefined }
            : i,
        );
        queueMicrotask(() => {
          flushSync(() => undefined); // Send is back in Stop's place before focus is read
          this.focusComposer();
        });
        void this.detach();
        this.afterReply();
        void this.refreshList().then(
          () => {
            this.chatTitle = this.convs.find((c) => c.id === this.convId)?.title ?? this.chatTitle;
          },
          () => undefined, // the connection went just then; the list is read again later
        );
        return;
    }
  }

  scheduleRender(): void {
    // Streaming tokens re-render at most ~12 times a second.
    if (this.renderTimer !== undefined) return;
    this.renderTimer = window.setTimeout(() => this.drawText(), 80);
  }

  /** Draw the streamed text that has not been drawn yet, if there is any. The reply grows
   * in place (onEvent appends to its text); a new copy of the last item is what tells its
   * row to draw the text again. Rows are kept by index. */
  private drawText(): void {
    if (this.renderTimer === undefined) return;
    clearTimeout(this.renderTimer);
    this.renderTimer = undefined;
    const n = this.items.length;
    if (n) this.items = [...this.items.slice(0, -1), { ...this.items[n - 1]! }];
  }

  push(item: Item): void {
    const items = this.items.filter(
      (i) => !(i.kind === "assistant" && !i.text),
    );
    this.items = [...items, item];
  }

  patchTool(
    id: string,
    patch: Partial<Extract<Item, { kind: "tool" }>>,
    fallback?: Item,
  ): void {
    let found = false;
    this.items = this.items.map((i) => {
      if (i.kind === "tool" && i.id === id) {
        found = true;
        return { ...i, ...patch };
      }
      return i;
    });
    if (!found && fallback)
      this.push({ ...(fallback as object), ...patch } as Item);
  }

  async answer(id: string, approved: boolean, note: string): Promise<void> {
    const card = this.items.find((i) => i.kind === "tool" && i.id === id) as
      | Extract<Item, { kind: "tool" }>
      | undefined;
    const prior = card ? { status: card.status, approval: card.approval } : undefined;
    this.stepAt = Date.now(); // the time it waited is not the tool's
    this.patchTool(id, { status: "running", approval: undefined });
    try {
      await this.ws.sendMessagePromise({
        type: "llm_agent/approve",
        conversation_id: this.convId,
        call_id: id,
        approved,
        note,
      });
    } catch (err) {
      if (prior) this.patchTool(id, prior); // show the buttons again
      this.push({ kind: "notice", text: errText(err), error: true });
    }
  }

  async answerQuestion(id: string, answer: Answer): Promise<void> {
    const card = this.items.find((i) => i.kind === "tool" && i.id === id && i.status === "waiting");
    if (card?.kind !== "tool" || !card.question) return;
    const open = card.question;
    this.stepAt = Date.now(); // the time it waited is not the tool's
    this.patchTool(id, { status: "running", question: { ...open, ...answer } });
    try {
      await this.ws.sendMessagePromise({
        type: "llm_agent/answer",
        conversation_id: this.convId,
        call_id: id,
        ...answer,
      });
    } catch (err) {
      this.patchTool(id, { status: "waiting", question: open }); // let them try again
      this.push({ kind: "notice", text: errText(err), error: true });
    }
  }

  async undo(item: Extract<Item, { kind: "tool" }>): Promise<void> {
    if (!item.snapshotId || !confirm(t("confirm_undo", { name: item.summary || item.name })))
      return;
    try {
      const res = await this.ws.sendMessagePromise<{ summary: string }>({
        type: "llm_agent/undo",
        snapshot_id: item.snapshotId,
        ...(this.convId ? { conversation_id: this.convId } : {}),
      });
      this.patchTool(item.id, { undone: true });
      this.push({ kind: "notice", text: t("undone_notice", { summary: res.summary }) });
    } catch (err) {
      this.push({ kind: "notice", text: errText(err), error: true });
    }
  }

  async stop(): Promise<void> {
    this.cutShort = true;
    if (this.convId) {
      await this.ws.sendMessagePromise({
        type: "llm_agent/cancel",
        conversation_id: this.convId,
      });
    }
  }

  // ---- input ---------------------------------------------------------------

  async loadModels(id = this.providerId): Promise<void> {
    if (!id || id in this.fetched || this.loadingModels.has(id)) return;
    this.loadingModels.add(id);
    try {
      const res = await this.ws.sendMessagePromise<{
        models: ModelSuggestion[];
        error: string | null;
      }>({ type: "llm_agent/models", provider_id: id });
      this.modelError = res.error ?? "";
      this.fetched = { ...this.fetched, [id]: res.models };
    } catch {
      // keep the built-in suggestions; try again next time
    } finally {
      this.loadingModels.delete(id);
    }
  }

  /** The mode this chat runs in, as a member's chat runs it (see agent.chat_mode). */
  get chatMode(): string {
    const mode = this.mode || this.info?.approval_mode || "ask_risky";
    return this.member && MEMBER_DOWNGRADED.has(mode) ? "ask_risky" : mode;
  }

  /** Switch the chat's mode. A saved chat keeps it on the server right away; a new chat
   * sends it with its first message. */
  async pickMode(mode: string): Promise<void> {
    const was = this.mode || this.info?.approval_mode || "ask_risky";
    if (mode === "planning" && was !== "planning") this.modeBefore = was;
    this.mode = mode;
    if (!this.convId || this.running) return;
    try {
      const res = await this.ws.sendMessagePromise<{ mode: string; mode_before_plan: string | null }>({
        type: "llm_agent/conversations/mode",
        conversation_id: this.convId,
        mode,
      });
      this.modeBefore = res.mode_before_plan;
    } catch (err) {
      this.push({ kind: "notice", text: errText(err), error: true });
    }
  }

  /** Run plan: back to the mode before planning (Auto if none) and the plan goes to
   * the model as the next message, in that mode (the message carries it). */
  runPlan(plan: string): void {
    const back = this.modeBefore && this.modeBefore !== "planning" ? this.modeBefore : "autopilot";
    this.mode = back;
    this.modeBefore = null;
    this.setText(`${t("run_plan_message")}\n\n${plan}`);
    this.submit();
  }

  /** The provider's models matching what is typed, suggestions first. Every word typed
   * must appear in the id or the name, so "gpt mini" finds gpt-5.4-mini. */
  matchingModels(query = this.modelQuery, id = this.providerId): ModelSuggestion[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const all = this.fetched[id] ?? this.info?.providers.find((p) => p.id === id)?.models ?? [];
    const hits = all.filter((m) => {
      const hay = `${m.id} ${m.label}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    return [...hits.filter((m) => m.suggested), ...hits.filter((m) => !m.suggested)];
  }

  pickModel(id: string): void {
    this.model = id;
    if (this.modelInput) this.modelInput.value = id;
    this.modelOpen = false;
    this.modelQuery = "";
    this.modelIndex = -1;
  }

  modelKey(e: Pick<KeyboardEvent, "key" | "target" | "preventDefault" | "stopPropagation">): void {
    const shown = this.matchingModels().slice(0, MODEL_ROWS);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      this.modelOpen = true;
      if (!shown.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      this.modelIndex = (this.modelIndex + step + shown.length) % shown.length;
      this.host.shadowRoot?.getElementById(`model-opt-${this.modelIndex}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = this.modelOpen && this.modelIndex >= 0 ? shown[this.modelIndex] : undefined;
      // a model id the list does not have (a new one, a local model) is taken as typed
      this.pickModel(picked ? picked.id : (e.target as HTMLInputElement).value.trim() || this.model);
    } else if (e.key === "Escape" && this.modelOpen) {
      e.preventDefault();
      e.stopPropagation();
      this.pickModel(this.model);
    }
  }

  /** Pick up after a reply that was cut off, stopped, or hit the tool limit. */
  continueTurn(overCap = false): void {
    this.setText(t("continue_message"));
    this.submit(overCap);
  }

  /** Put a sent message (index in `items`) back in the composer. Sending it replaces
   * that message and everything after it. */
  edit(at: number): void {
    const item = this.items[at];
    if (item?.kind !== "user") return;
    this.editAt = at;
    this.clearAttachments();
    this.attach(item.images ?? [], (item.files ?? []).filter((f) => f.data));
    if (item.photos && !item.images) this.photosNotKept();
    if (item.files?.some((f) => !f.data))
      this.push({ kind: "notice", text: t("files_not_kept") });
    this.setText(item.text);
    this.input!.focus();
  }

  cancelEdit(): void {
    this.editAt = -1;
    this.clearAttachments();
    this.setText(loadDraft(this.draftKey, this.convId));
  }

  async onPick(input: HTMLInputElement): Promise<void> {
    const picked = [...(input.files ?? [])];
    input.value = "";
    await this.addFiles(picked);
  }

  async onPaste(ev: ClipboardEvent): Promise<void> {
    const files = [...(ev.clipboardData?.files ?? [])];
    if (!files.length) return;
    ev.preventDefault();
    await this.addFiles(files);
  }

  /** The composer is hidden while Changes, Notes or Usage shows, so nothing may land in
   * it unseen. */
  get takesFiles(): boolean {
    return !this.showChanges;
  }

  /** Pictures go the photo way (re-encoded, metadata dropped); everything else is
   * checked here and read as it is. The server decides again from the bytes. */
  async addFiles(list: File[]): Promise<void> {
    const pictures = list.filter(isPicture);
    if (pictures.length) await this.addPhotos(pictures);
    const gen = this.attachGen;
    for (const file of list.filter((f) => !isPicture(f))) {
      const name = file.name || t("that_file");
      const error = (key: Key, vars: Record<string, string | number> = {}) =>
        this.push({ kind: "notice", text: t(key, { name, ...vars }), error: true });
      if (filesIn(this.waiting).length >= MAX_FILES) {
        error("too_many_files", { count: MAX_FILES });
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        error("file_too_large", { limit: fmtBytes(MAX_FILE_BYTES) });
        continue;
      }
      if (this.payload() + base64Length(file.size) > PAYLOAD_BUDGET) {
        error("files_over_total");
        continue;
      }
      let read: AttachedFile | null;
      try {
        read = await readFile(file);
      } catch {
        error("file_unreadable");
        continue;
      }
      // cleared, sent or switched chats while reading: drop it
      if (gen !== this.attachGen) return;
      if (!read) error("file_unsupported");
      else if (this.payload() + (read.data?.length ?? 0) > PAYLOAD_BUDGET)
        error("files_over_total");
      else this.attach([], [read]);
    }
  }

  /** Base64 characters already attached, photos included. */
  payload(): number {
    return (
      photosIn(this.waiting).reduce((n, p) => n + p.data.length, 0) +
      filesIn(this.waiting).reduce((n, f) => n + (f.data?.length ?? 0), 0)
    );
  }

  photosNotKept(): void {
    this.push({
      kind: "notice",
      text: t("photos_not_kept"),
    });
  }

  async addPhotos(files: File[]): Promise<void> {
    const gen = this.attachGen;
    for (const file of files) {
      if (photosIn(this.waiting).length >= MAX_PHOTOS) break;
      try {
        const photo = await shrinkPhoto(file);
        // cleared, sent or switched chats while encoding: drop it
        if (gen !== this.attachGen || photosIn(this.waiting).length >= MAX_PHOTOS) return;
        this.attach([photo], []);
      } catch {
        this.push({
          kind: "notice",
          text: t("photo_unreadable", { name: file.name || t("that_picture") }),
          error: true,
        });
      }
    }
  }

  onKey(ev: KeyboardEvent): void {
    if (!ev.isComposing && this.slash?.()?.handleKeyDown(ev)) return;
    if (this.mentions.length && !ev.isComposing) {
      const n = this.mentions.length;
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        this.mentionIndex =
          (this.mentionIndex + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
        return;
      }
      if (ev.key === "Enter" || ev.key === "Tab") {
        ev.preventDefault();
        this.pickMention(this.mentions[this.mentionIndex]);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.mentions = [];
        return;
      }
    }
    if (
      ev.key === "ArrowUp" &&
      !ev.isComposing &&
      !this.input?.value &&
      !this.running &&
      !this.queued.length &&
      this.editAt < 0 &&
      this.convId
    ) {
      const last = this.lastUserIndex();
      if (last >= 0) {
        ev.preventDefault();
        this.edit(last);
      }
      return;
    }
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      const modifier = ev.ctrlKey || ev.metaKey;
      if (this.prefs.send === "ctrl" && !modifier) return; // plain Enter is a new line
      // Inside a code block Enter is a new line too: code is typed line by line, and half
      // a block is never what someone meant to send. Ctrl or Cmd+Enter still sends.
      if (!modifier && this.input && insideFence(this.input.value, this.input.selectionStart)) return;
      ev.preventDefault();
      this.submit();
    }
  }

  onInput(): void {
    // Not setText: rewriting the box while someone types would move their cursor.
    this.stored(this.composed);
    this.slash?.()?.setCursorPosition(this.input?.selectionStart ?? 0);
    this.updateMentions();
  }

  /** Show `@` suggestions for the word being typed at the cursor. */
  updateMentions(): void {
    const ta = this.input;
    const hass = this.hass;
    if (!ta || !hass) return;
    const before = ta.value.slice(0, ta.selectionStart ?? ta.value.length);
    const m = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!m) {
      this.mentions = [];
      return;
    }
    this.mentionStart = before.length - m[2].length - 1;
    this.mentions = findMentions(hass, m[2]);
    this.mentionIndex = 0;
  }

  pickMention(item: Mention): void {
    const ta = this.input!;
    const end = ta.selectionStart ?? ta.value.length;
    const value = ta.value;
    const label = `@${this.picked.add(item.label, item.insert)} `;
    ta.setMentions(this.picked.labels());
    ta.value = value.slice(0, this.mentionStart) + label + value.slice(end);
    this.stored(this.composed);
    const pos = this.mentionStart + label.length;
    ta.setSelectionRange(pos, pos);
    this.mentions = [];
    ta.focus();
  }

  /** Scrolling up stops following the newest message, reaching the bottom starts it
   * again. "Not at the bottom" alone does not mean the person scrolled: content that
   * grows late (the cards of a dashboard preview) sends a scroll event too. */
  onScroll(): void {
    const el = this.scroller;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) this.stickToBottom = true;
    else if (el.scrollTop < this.lastTop) this.stickToBottom = false;
    this.lastTop = el.scrollTop;
  }

  toNewest(): void {
    this.stickToBottom = true;
    if (this.scroller) this.scroller.scrollTop = this.scroller.scrollHeight;
  }

  pickProvider(id: string): void {
    this.providerId = id;
    this.model = this.provider?.default_model ?? "";
  }

  placeholder(): string {
    return this.slim
      ? t("composer_placeholder")
      : `${t("composer_placeholder")} (${t(this.prefs.send === "ctrl" ? "keys_ctrl" : "keys_enter")})`;
  }

  listOpen(): boolean {
    return this.slim ? this.showList : this.prefs.listOpen;
  }

  search(query: string): void {
    this.query = query;
    clearTimeout(this.searchTimer);
    if (!this.query.trim()) {
      this.hits = null;
      return;
    }
    this.searchTimer = window.setTimeout(async () => {
      const res = await this.ws.sendMessagePromise<{
        conversations: ConvSummary[];
      }>({ type: "llm_agent/conversations/search", query });
      if (query === this.query) this.hits = res.conversations;
    }, 300);
  }

  exportChat(): void {
    const md = toMarkdown(this.chatTitle, this.items);
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug(this.chatTitle) || "chat"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
