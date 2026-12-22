// The panel's frame: chat list, header, and under it the chat or one of the views.
import { ThreadPrimitive } from "@assistant-ui/react";
import { type ComponentProps, type DragEvent, type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { Icon } from "../components/ui/icon";
import { IconButton } from "../components/ui/icon-button";
import { PortalContainer } from "../components/ui/popover";
import { type Key, t } from "../i18n";
import { cn } from "../lib/utils";
import { Changes } from "../views/changes";
import { Notes } from "../views/notes";
import { Prompts } from "../views/prompts";
import { Settings } from "../views/settings";
import { Usage } from "../views/usage";
import { Composer } from "./composer";
import { chatName, greeting, modeName, welcomeTips } from "./format";
import { usePanel, useStore } from "./hooks";
import { ChatList } from "./list";
import { Messages } from "./messages";
import { Prefs } from "./prefs";
import { RuntimeProvider } from "./runtime";

export function Panel() {
  const loadError = useStore((s) => s.loadError);
  const noProvider = useStore((s) => !!s.info && !s.info.providers.length);
  const language = useStore((s) => s.language);
  const popups = useRef<HTMLDivElement>(null);
  if (loadError || noProvider)
    return (
      <div className="p-8 text-center text-muted-foreground">
        {loadError ? t("load_error", { error: loadError }) : t("no_provider")}
      </div>
    );
  return (
    <PortalContainer value={popups}>
      <div className="relative h-full">
        <RuntimeProvider>
          {/* keyed by language: words are looked up as things are drawn, and much of what
              is drawn is kept until its own data changes */}
          <Layout key={language} />
        </RuntimeProvider>
        <div ref={popups} className="absolute top-0 left-0 z-10" />
      </div>
    </PortalContainer>
  );
}

function Layout() {
  const store = usePanel();
  const slim = useStore((s) => s.slim);
  const listOpen = useStore((s) => s.listOpen());
  const view = useStore((s) => (s.showChanges ? s.view : undefined));
  const showSettings = useStore((s) => s.showSettings);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // Esc stops a reply from anywhere in the panel, unless it closed a popover or the @
    // list (those prevent the default) first. Using the key marks it used too, so the
    // floating window around an embedded panel stays open.
    if (store.showPrefs) {
      e.preventDefault();
      store.showPrefs = false;
    } else if (store.running && !e.defaultPrevented && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void store.stop();
    }
  };

  // Dropping a file anywhere on the panel attaches it. Without preventDefault on dragover
  // the browser would open the dropped file in place of Home Assistant.
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = store.takesFiles ? "copy" : "none";
      store.dragging = store.takesFiles;
    },
    onDragLeave: (e: DragEvent) => {
      // leaving for a child element is not leaving the panel
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) store.dragging = false;
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      store.dragging = false;
      if (store.takesFiles) void store.addFiles([...e.dataTransfer.files]);
    },
  };

  return (
    <div className={cn("layout scaled relative flex h-full", slim && "narrow")} onKeyDown={onKeyDown}>
      {listOpen && <ChatList />}
      <main className="flex min-w-0 flex-1 flex-col" {...drop}>
        <Header />
        {view === "notes" && <Notes />}
        {view === "prompts" && <Prompts />}
        {view === "usage" && <Usage />}
        {view === "changes" && <Changes />}
        {/* a view takes the chat's place; the chat keeps its state underneath */}
        <ThreadPrimitive.Root className={view ? "hidden" : "contents"}>
          <Status />
          <ThreadPrimitive.Viewport
            className="messages flex flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-[max(20px,calc((100%-780px)/2))] py-6 compact:gap-1.5 compact:py-2.5"
            role="log"
            aria-label={t("conversation")}
            ref={store.watchMessages}
            onScroll={() => store.onScroll()}
            // following the newest message is the store's job; see watchMessages
            autoScroll={false}
            scrollToBottomOnRunStart={false}
            scrollToBottomOnInitialize={false}
            scrollToBottomOnThreadSwitch={false}
          >
            <Welcome />
            <Messages />
          </ThreadPrimitive.Viewport>
          <Composer />
        </ThreadPrimitive.Root>
      </main>
      {showSettings && <Settings />}
    </div>
  );
}

/** What just happened, for a screen reader. */
function Status() {
  const announce = useStore((s) => s.announce);
  return (
    <div className="sr-only" role="status" aria-live="polite">
      {announce}
    </div>
  );
}

function Header() {
  const store = usePanel();
  const ref = useRef<HTMLElement>(null);
  const embedded = useStore((s) => s.embedded);
  const slim = useStore((s) => s.slim);
  const listOpen = useStore((s) => s.listOpen());
  const title = useStore((s) => s.chatTitle);
  const hasItems = useStore((s) => s.items.length > 0);
  const member = useStore((s) => s.member);
  const view = useStore((s) => (s.showChanges ? s.view : undefined));
  return (
    <header
      ref={ref}
      className="relative z-6 flex h-[61px] flex-none items-center gap-1 border-b border-border bg-background/85 pr-3 pl-5 backdrop-blur-[8px]"
    >
      {!embedded && <MenuButton />}
      <IconButton
        icon={slim ? "mdi:forum-outline" : "mdi:dock-left"}
        title={t(listOpen ? "hide_chats" : "show_chats")}
        label={t("conversations")}
        aria-expanded={listOpen}
        onClick={() => (slim ? (store.showList = !listOpen) : store.setPref("listOpen", !listOpen))}
      />
      <div className="title flex-1 overflow-hidden text-[16px] font-semibold tracking-[-0.01em] text-ellipsis whitespace-nowrap">
        {view ? t(view === "notes" ? "home_notes" : view) : chatName(title)}
      </div>
      {hasItems && (
        <IconButton icon="mdi:tray-arrow-down" title={t("export_title")} label={t("export")} onClick={() => store.exportChat()} />
      )}
      {!listOpen && <IconButton icon="mdi:square-edit-outline" label={t("new_chat")} onClick={() => store.newChat()} />}
      {!member && (
        <>
          <ViewButton view="notes" title="home_notes" label="home_notes" icon="mdi:notebook-outline" />
          <ViewButton view="changes" title="changes_title" label="changes" icon="mdi:history" />
          <ViewButton view="usage" title="usage_view_title" label="usage" icon="mdi:chart-bar" />
        </>
      )}
      <Prefs header={ref} />
    </header>
  );
}

function ViewButton(p: { view: "notes" | "changes" | "usage"; title: Key; label: Key; icon: string }) {
  const store = usePanel();
  const on = useStore((s) => s.showChanges && s.view === p.view);
  return (
    <IconButton
      icon={p.icon}
      title={t(p.title)}
      label={t(p.label)}
      aria-pressed={on}
      onClick={() => {
        store.view = p.view;
        store.showChanges = !on;
      }}
    />
  );
}

/** Home Assistant's own menu button, which wants objects as properties. React sets a
 * property only on an element that already has it and an attribute otherwise, and this
 * one may still be loading, so they are set by hand. */
function MenuButton() {
  const ref = useRef<HTMLElement>(null);
  const hass = useStore((s) => s.hass);
  const narrow = useStore((s) => s.narrow);
  useLayoutEffect(() => {
    if (ref.current) Object.assign(ref.current, { hass, narrow });
  }, [hass, narrow]);
  return <ha-menu-button ref={ref as ComponentProps<"span">["ref"]} />;
}

/** The empty chat: a greeting and a few requests to start from. */
function Welcome() {
  const store = usePanel();
  const empty = useStore((s) => !s.items.length);
  const name = useStore((s) => s.hass?.user?.name?.split(" ")[0]);
  const member = useStore((s) => s.member);
  const mode = useStore((s) => s.info?.approval_mode);
  // as text: hass changes all the time, the tips almost never
  const tips = useStore((s) => (s.items.length ? "[]" : JSON.stringify(welcomeTips(s.hass, s.member))));
  if (!empty) return null;
  return (
    <div className="welcome my-auto px-2 text-center leading-[1.55] text-muted-foreground">
      <div className="mx-auto mb-3.5 flex size-14 items-center justify-center rounded-[18px] bg-primary-soft text-primary">
        <Icon icon="mdi:robot-happy-outline" />
      </div>
      <h2 className="mb-1.5 text-[26px] font-[650] tracking-[-0.02em] text-foreground">
        {name ? t("greeting_name", { greeting: greeting(), name }) : greeting()}
      </h2>
      <p className="mx-auto max-w-[520px]">{t(member ? "welcome_member" : "welcome_admin")}</p>
      {!member && (
        <span className="mt-3.5 inline-flex items-center gap-1.5 rounded-full bg-muted py-1 pr-3 pl-2 text-[12.5px]">
          <Icon icon="mdi:shield-check-outline" />
          {modeName(mode)}
        </span>
      )}
      <div className="mx-auto mt-6 grid max-w-[620px] grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5">
        {(JSON.parse(tips) as { text: string; icon: string }[]).map((tip) => (
          <button
            key={tip.text}
            type="button"
            className="tip flex cursor-pointer items-start gap-2.5 rounded-[14px] border border-border bg-card px-3.5 py-3 text-left text-[14px] leading-[1.4] text-foreground shadow-sm transition-[border-color,transform,box-shadow] duration-[120ms] hover:-translate-y-px hover:border-[color-mix(in_srgb,var(--primary)_45%,var(--border))] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={() => {
              store.setText(tip.text);
              store.input?.focus();
            }}
          >
            <Icon icon={tip.icon} size={18} className="mt-px flex-none text-primary" />
            <span>{tip.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
