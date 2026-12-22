// Home Assistant talks to a panel through a custom element: it makes the element by tag
// name and sets properties on it, `hass` above all. React has no element of its own, so
// this is the thin shell between the two. It hands every property to the store and draws
// the React panel once, into its shadow root.
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { StoreContext } from "./chat/hooks";
import { Panel } from "./chat/layout";
import { PanelStore } from "./chat/store";
import css from "./panel.css?inline";
import type { PageContext } from "./pagecontext";
import type { Hass } from "./types";

// The floating chat (and the e2e test) read the page with the same collector the chip
// shows, from this one bundle.
export { collectPageContext } from "./pagecontext";
export type { PageContext } from "./pagecontext";

const styles = new CSSStyleSheet();
styles.replaceSync(css);

class LlmAgentPanel extends HTMLElement {
  readonly #store = new PanelStore(this);

  constructor() {
    super();
    // A property set before the element was defined sits on the instance and would hide
    // the accessor below; set it again, through the accessor.
    for (const key of ["hass", "narrow", "pageContext", "embedded"] as const) {
      if (!Object.prototype.hasOwnProperty.call(this, key)) continue;
      const self = this as Record<string, unknown>;
      const v = self[key];
      delete self[key];
      self[key] = v;
    }
  }

  get hass(): Hass | undefined {
    return this.#store.hass;
  }

  set hass(hass: Hass | undefined) {
    this.#store.setHass(hass);
  }

  get narrow(): boolean | undefined {
    return this.#store.narrow;
  }

  set narrow(on: boolean | undefined) {
    this.#store.narrow = on;
  }

  get pageContext(): PageContext | undefined {
    return this.#store.page;
  }

  set pageContext(page: PageContext | undefined) {
    this.#store.setPage(page);
  }

  get embedded(): boolean {
    return this.#store.embedded;
  }

  /** Reflected as the embedded attribute, which panel.css matches. */
  set embedded(on: boolean) {
    this.#store.embedded = on;
    this.toggleAttribute("embedded", on);
  }

  connectedCallback(): void {
    if (!this.shadowRoot) {
      // Drawn once and kept, so a move in the page (the floating window keeps one panel
      // for the life of the page) loses nothing.
      const root = this.attachShadow({ mode: "open" });
      root.adoptedStyleSheets = [styles];
      // At once, so the composer is there when the store fills it.
      flushSync(() =>
        createRoot(root).render(createElement(StoreContext, { value: this.#store }, createElement(Panel))),
      );
    }
    this.#store.connected();
  }

  disconnectedCallback(): void {
    // A move (out and back in within the same task) is not a leave.
    queueMicrotask(() => {
      if (!this.isConnected) this.#store.disconnected();
    });
  }
}

// The bundle can be loaded twice: by the panel page and by the floating chat.
if (!customElements.get("llm-agent-panel")) customElements.define("llm-agent-panel", LlmAgentPanel);
