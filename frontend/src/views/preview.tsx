// Renders a proposed dashboard with Home Assistant's own cards, before it is saved.
// Only built-in cards that draw the home's entities are rendered. Anything that could
// load an address chosen by the proposal or run code (add-on cards, templates, pictures,
// markdown, maps, web pages, style overrides) is listed as not shown, so a proposal
// can't make the browser fetch or run anything before it is approved.
// The cards are Home Assistant's own elements and draw entity state, so unlike the rest
// of the panel this hands them the whole hass on every change, as HA does.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../chat/hooks";
import { t } from "../i18n";
import { cn, errText } from "../lib/utils";

type Card = Record<string, unknown>;
interface View {
  title?: string;
  path?: string;
  cards?: Card[];
  sections?: { cards?: Card[] }[];
}
interface CardHelpers {
  createCardElement(config: Card): HTMLElement & { hass?: unknown };
}
declare global {
  interface Window {
    loadCardHelpers?: () => Promise<CardHelpers>;
  }
}

// Built-in cards that draw entities only. Stacks are checked card by card.
const SAFE_CARDS = new Set([
  "alarm-panel",
  "button",
  "calendar",
  "entities",
  "entity",
  "gauge",
  "glance",
  "heading",
  "history-graph",
  "humidifier",
  "light",
  "logbook",
  "sensor",
  "statistic",
  "statistics-graph",
  "thermostat",
  "tile",
  "todo-list",
]);
const STACKS = new Set(["horizontal-stack", "vertical-stack", "grid"]);
const SAFE_ROWS = new Set(["section", "divider"]);
// Text that could point somewhere or be evaluated: addresses, CSS url(), templates
// (Jinja and add-on JavaScript), HTML, add-on element names, and backslash escapes that
// could spell any of these in CSS.
const UNSAFE_TEXT = /\\|\/\/|url\s*\(|\{\{|\{%|\[\[\[|<|custom:|javascript:|data:/i;
const UNSAFE_KEYS = new Set(["card_mod", "style", "image", "image_entity", "camera_image"]);

function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (typeof value === "string") return !UNSAFE_TEXT.test(value);
  if (Array.isArray(value)) return value.every((v) => safeValue(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.entries(value).every(
      ([k, v]) => !UNSAFE_KEYS.has(k) && !UNSAFE_TEXT.test(k) && safeValue(v, depth + 1),
    );
  }
  return true;
}

export function viewCards(view: View): Card[] {
  const cards = [...(view.cards ?? [])];
  for (const section of view.sections ?? []) cards.push(...(section.cards ?? []));
  return cards.filter((c) => c && typeof c === "object");
}

// Home Assistant defines loadCardHelpers once its dashboard code has loaded. When the
// panel is opened directly, that hasn't happened yet, so ask the frontend's own panel
// resolver to load the dashboard panel (nothing is shown or navigated).
async function cardHelpers(): Promise<CardHelpers | undefined> {
  if (!window.loadCardHelpers) {
    try {
      type Resolver = HTMLElement & {
        hass?: unknown;
        _updateRoutes?: () => void;
        routerOptions?: { routes?: Record<string, { load?: () => Promise<unknown> }> };
      };
      const resolver = document.createElement("partial-panel-resolver") as Resolver;
      resolver.hass = { panels: [{ url_path: "llm-preview", component_name: "lovelace" }] };
      resolver._updateRoutes?.();
      await resolver.routerOptions?.routes?.["llm-preview"]?.load?.();
    } catch {
      // fall through: the preview reports that it isn't available
    }
  }
  for (let i = 0; i < 50 && !window.loadCardHelpers; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  return window.loadCardHelpers?.();
}

export function previewable(card: Card, depth = 0): boolean {
  if (!card || typeof card !== "object" || depth > 5) return false;
  const type = card.type;
  if (typeof type !== "string") return false;
  if (STACKS.has(type)) {
    const { cards, ...rest } = card;
    return (
      Array.isArray(cards) &&
      cards.every((c) => previewable(c as Card, depth + 1)) &&
      safeValue(rest)
    );
  }
  if (!SAFE_CARDS.has(type)) return false;
  const rows = card.entities;
  if (
    Array.isArray(rows) &&
    !rows.every(
      (r) =>
        typeof r === "string" ||
        (r && typeof r === "object" && (!("type" in r) || SAFE_ROWS.has(String(r.type)))),
    )
  ) {
    return false;
  }
  return safeValue(card);
}

type CardEl = HTMLElement & { hass?: unknown };

/** The view's cards, made but not yet on the page, and how many were left out. */
async function build(view: View): Promise<{ cards: CardEl[]; skipped: number }> {
  const helpers = await cardHelpers();
  if (!helpers) throw new Error("card helpers aren't available");
  const cards: CardEl[] = [];
  let skipped = 0;
  for (const config of viewCards(view).slice(0, 40)) {
    if (previewable(config)) cards.push(helpers.createCardElement(config));
    else skipped++;
  }
  return { cards, skipped };
}

export function DashboardPreview({ config }: { config: object }) {
  const all = (config as { views?: unknown }).views;
  const views: View[] = Array.isArray(all) ? all : [];
  const [at, setAt] = useState(0);
  const [built, setBuilt] = useState<{ cards: CardEl[]; skipped: number; error?: string }>({ cards: [], skipped: 0 });
  const view = views[at];

  useEffect(() => {
    if (!view) return undefined;
    let current = true; // a slower older build must not replace a newer one
    build(view).then(
      (b) => current && setBuilt(b),
      (err) => current && setBuilt({ cards: [], skipped: 0, error: errText(err) }),
    );
    return () => {
      current = false;
    };
  }, [view]);

  const note = "my-1.5 text-[0.9em] text-muted-foreground";
  if (!views.length) return <p className={note}>{t("preview_no_views")}</p>;
  return (
    <div data-view="preview" className="py-2">
      {views.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {views.map((v, i) => (
            <button
              key={i}
              type="button"
              className={cn(
                "cursor-pointer rounded-xl border border-border px-2.5 py-0.5",
                i === at && "on border-primary bg-primary text-primary-foreground",
              )}
              onClick={() => setAt(i)}
            >
              {v.title || v.path || t("preview_view", { n: i + 1 })}
            </button>
          ))}
        </div>
      )}
      {built.error && <p className={note}>{t("preview_unavailable", { error: built.error })}</p>}
      <Cards cards={built.cards} />
      {built.skipped > 0 && (
        <p className={note}>
          {built.skipped > 1 ? t("preview_skipped_n", { count: built.skipped }) : t("preview_skipped_one")}
        </p>
      )}
    </div>
  );
}

const grid = new CSSStyleSheet();
grid.replaceSync(`:host {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 8px;
  pointer-events: none; /* a preview, not a remote control */
}`);

/** The cards, in a shadow root of their own. The panel's CSS starts by setting margin,
 * padding and border to zero on every element, and a rule from outside beats a card's
 * own :host rule, so without this the cards would lose theirs. */
function Cards({ cards }: { cards: CardEl[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const hass = useStore((s) => s.hass);
  useEffect(() => {
    // hass first: a card draws as soon as it is on the page
    for (const card of cards) card.hass = hass;
  }, [cards, hass]);
  useEffect(() => {
    const el = ref.current!;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [grid];
    root.replaceChildren(...cards);
  }, [cards]);
  return <div ref={ref} inert />;
}
