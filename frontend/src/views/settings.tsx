// Integration settings inside the panel. Before this, changing a setting meant leaving
// the chat for Settings > Devices & services > LLM Agent > Configure. This view drives
// that same options flow (the one the gear on the integration page opens) over Home
// Assistant's flow API, the REST calls HA's own dialog makes, so every check and every
// save stays HA's and the integration's. Nothing here validates or writes options.
// It renders only what config_flow.py uses: menus, forms with sections, and the text,
// password, url, number, boolean, select and object selectors plus plain strings. A
// step it cannot draw (the ChatGPT sign-in's progress step, a selector added later)
// is never half drawn: it says so in one line and offers the same step in HA instead.
// Admin only: the panel hides the entry from members, and HA refuses the flow API to
// anyone who is not an admin whatever this file does.
// The inputs keep their own values and write them to a plain object that is read when
// the form is sent, so typing draws nothing again.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { usePanel } from "../chat/hooks";
import type { PanelStore } from "../chat/store";
import { Button } from "../components/ui/button";
import { Checkbox, Input, NativeSelect, Textarea } from "../components/ui/field";
import { Icon } from "../components/ui/icon";
import { IconButton } from "../components/ui/icon-button";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import { renderMarkdown } from "../markdown";
import type { Hass } from "../types";

type Api = Hass & {
  callApi<T>(method: "GET" | "POST" | "DELETE", path: string, data?: object): Promise<T>;
};
interface Field {
  name: string;
  type?: string;
  default?: unknown;
  description?: { suggested_value?: unknown };
  selector?: Record<string, Record<string, any>>;
  schema?: Field[];
  expanded?: boolean;
}
interface Step {
  type: string;
  flow_id: string;
  step_id?: string;
  data_schema?: Field[];
  errors?: Record<string, string> | null;
  description_placeholders?: Record<string, string> | null;
  menu_options?: string[] | Record<string, string>;
  reason?: string;
}
type Values = Record<string, any>;
const API = "config/config_entries/options/flow";
const KINDS = ["text", "number", "boolean", "select", "object"];
const C = "component.llm_agent.";

/** The integration's page in Home Assistant. Relative, so it works behind any host. */
export const HA_PAGE = "/config/integrations/integration/llm_agent";

/** Go to a Home Assistant page in this tab, the way HA's own links do: a full page
 * load would restart the app, and a new tab would leave the panel behind. */
export function openInHa(): void {
  history.pushState(null, "", HA_PAGE);
  window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
}

const kind = (f: Field) => (f.type === "string" ? "text" : Object.keys(f.selector ?? {})[0]);
const cfg = (f: Field) => f.selector?.[kind(f)] ?? {};
/** Every field is one this file draws: a step with any other is handed to HA whole. */
const drawable = (fs: Field[]): boolean =>
  fs.every((f) =>
    f.type === "expandable"
      ? drawable(f.schema ?? [])
      : KINDS.includes(kind(f)) && !cfg(f).multiple,
  );
const initial = (fs: Field[]): Values =>
  Object.fromEntries(
    fs.map((f) => [
      f.name,
      f.type === "expandable" ? initial(f.schema ?? []) : f.description?.suggested_value ?? f.default,
    ]),
  );
const msg = (e: any): string => e?.body?.message ?? e?.message ?? e?.error ?? String(e);

/** Everything shown. `done` after a save: 0 nothing reloaded, 2 reloaded, 1 or 3 it did
 * not come back. */
interface State {
  step?: Step | undefined;
  busy?: boolean;
  error?: string;
  stuck?: boolean;
  done?: number;
  saving?: boolean;
}

/** One run of Home Assistant's options flow: what it answered, what was typed, and the
 * calls that move it on. Not a component, because its long waits (a save that reloads
 * the integration) must read what is true now rather than at the last render. */
class Flow {
  state: State = {};
  /** Goes up with each step HA sends, so the form is made anew for a new step and left
   * alone, with its focus and text, when the same step comes back with field errors. */
  round = 0;
  values: Values = {};
  /** Object selectors are edited as JSON text; the text is parsed when sent. */
  raw: Record<string, string> = {};
  #words: Record<string, string> = {};
  #entry: string | undefined;
  #unsub: Promise<() => Promise<void>> | undefined;
  #closed = false;
  /** Where the entry is in the reload a save starts: 0 none seen, 1 down, 2 loaded
   * again, 3 failed to load. Read from config_entries/subscribe, opened before the
   * first submit, because the reload can finish before the save's own answer arrives. */
  #cycle = 0;

  constructor(
    readonly store: PanelStore,
    readonly draw: () => void,
  ) {}

  get #hass(): Api {
    return this.store.hass as Api;
  }

  put(state: State): void {
    this.state = state;
    if (!this.#closed) this.draw();
  }

  /** A translation from the integration's strings, with the step's placeholders. */
  tr(key: string): string {
    const ph = this.state.step?.description_placeholders;
    const text = this.#words[C + key] ?? "";
    return ph ? text.replace(/\{(\w+)\}/g, (m, k) => ph[k] ?? m) : text;
  }

  /** End the flow on HA's side, as closing HA's dialog does: a sign-in step waiting in
   * the background stops instead of running out its 15 minutes. */
  drop(): void {
    const st = this.state.step;
    if (st && ["form", "menu", "progress", "external"].includes(st.type))
      void this.#hass.callApi("DELETE", `${API}/${st.flow_id}`)?.catch(() => undefined);
  }

  close(): void {
    this.#closed = true;
    void this.#unsub?.then((u) => u()).catch(() => undefined);
    this.#unsub = undefined;
    this.drop();
  }

  show(step: Step): void {
    const fs = step.data_schema ?? [];
    // a menu's schema is HA's own next_step_id list, drawn as buttons, never as fields
    const stuck =
      !["form", "menu", "abort", "create_entry"].includes(step.type) || (step.type === "form" && !drawable(fs));
    if (step.type === "form") {
      this.values = initial(fs);
      this.raw = {};
    }
    this.round++;
    this.put({ step, stuck });
    if (stuck || this.#closed) this.drop();
  }

  async begin(): Promise<void> {
    const h = this.#hass;
    this.put({ busy: true });
    try {
      let ready = () => {};
      const first = new Promise<void>((r) => (ready = r));
      this.#unsub ??= h.connection.subscribeMessage<{ type: string | null; entry: any }[]>(
        (evs) => {
          for (const { type, entry: e } of evs) {
            if (e.domain !== "llm_agent") continue;
            if (!type) this.#entry ??= e.entry_id;
            else if (e.entry_id === this.#entry)
              this.#cycle =
                e.state === "loaded" ? this.#cycle && 2 : /error|retry|failed/.test(e.state) ? 3 : this.#cycle || 1;
          }
          ready();
        },
        { type: "config_entries/subscribe" },
      );
      await this.#unsub;
      if (!this.#entry) await first;
      const res = await Promise.all(
        ["options", "selector"].map((category) =>
          h.connection.sendMessagePromise<{ resources: Record<string, string> }>({
            type: "frontend/get_translations",
            language: h.locale?.language ?? "en",
            category,
            integration: ["llm_agent"],
          }),
        ),
      );
      this.#words = Object.assign({}, ...res.map((r) => r?.resources));
      if (!this.#entry) throw new Error(t("no_provider"));
      if (this.#closed) return;
      this.show(await h.callApi<Step>("POST", API, { handler: this.#entry, show_advanced_options: false }));
    } catch (e) {
      this.put({ error: msg(e) });
    }
  }

  async send(data: object): Promise<void> {
    const st = this.state.step!;
    this.put({ ...this.state, busy: true });
    this.#cycle = 0;
    let next: Step;
    try {
      next = await this.#hass.callApi<Step>("POST", `${API}/${st.flow_id}`, data);
    } catch (e: any) {
      // HA's schema check answers 400 with the message for each field
      const errors = e?.body?.errors;
      this.put(errors ? { step: { ...st, errors } } : { ...this.state, busy: false, error: msg(e) });
      return;
    }
    if (next.type !== "create_entry") return this.show(next);
    this.put({ step: next, saving: true });
    // A save that changed something reloads the entry (HA does that, through the
    // integration's update listener). One that changed nothing does not, so the wait
    // for it to start is short; the wait for it to finish is not.
    for (let i = 0; i < 600 && this.#cycle < 2 && (this.#cycle || i < 30); i++)
      await new Promise((r) => setTimeout(r, 100));
    this.put({ step: next, done: this.#cycle });
    if (this.#cycle === 2) void this.store.reloaded();
  }

  submit(): void {
    let bad = "";
    const pack = (fs: Field[], src: Values, sec = ""): Values => {
      const out: Values = {};
      for (const f of fs) {
        if (f.type === "expandable") {
          out[f.name] = pack(f.schema ?? [], src[f.name] ?? {}, f.name);
          continue;
        }
        let x = src[f.name];
        const r = this.raw[`${sec}.${f.name}`];
        if (r !== undefined) {
          try {
            x = r.trim() ? JSON.parse(r) : undefined;
          } catch {
            bad = f.name;
          }
        }
        // HA's own form leaves out an emptied optional field rather than sending ""
        if (x !== undefined && x !== null && x !== "" && !Number.isNaN(x)) out[f.name] = x;
      }
      return out;
    };
    const step = this.state.step!;
    const data = pack(step.data_schema ?? [], this.values);
    if (bad) this.put({ ...this.state, step: { ...step, errors: { [bad]: t("settings_bad_json") } } });
    else void this.send(data);
  }
}

const HELP = "md-help text-[13px] leading-normal text-muted-foreground [&_a]:underline";
const NOTE = "note text-[13px] leading-normal text-muted-foreground";
const ERROR = "err text-[13px] text-destructive";

const Help = ({ text }: { text: string }) =>
  text ? <div className={HELP} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} /> : null;

const Buttons = ({ children }: { children: ReactNode }) => (
  <div className="bar flex flex-wrap justify-end gap-2">{children}</div>
);

export function Settings() {
  const store = usePanel();
  const [, draw] = useState(0);
  const ref = useRef<Flow>(null);
  const flow = (ref.current ??= new Flow(store, () => draw((n) => n + 1)));
  useEffect(() => {
    void flow.begin();
    return () => flow.close();
  }, [flow]);

  const { step, busy, saving, done, error, stuck } = flow.state;
  const id = step?.step_id ?? "init";
  const title = (step?.type !== "create_entry" && flow.tr(`options.step.${id}.title`)) || t("integration_settings");
  const close = () => (store.showSettings = false);

  const inHa = (
    <Button variant="secondary" size="sm" onClick={openInHa}>
      {t("open_in_ha")}
    </Button>
  );
  const again = (
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void flow.begin()}>
      {t("settings_menu")}
    </Button>
  );

  const content = (): ReactNode => {
    if (error)
      return (
        <>
          <div className={ERROR} role="alert">
            {t("settings_error", { error })}
          </div>
          <Buttons>
            {again}
            {inHa}
          </Buttons>
        </>
      );
    if (!step) return <div className={NOTE}>{t("settings_loading")}</div>;
    if (stuck)
      return (
        <>
          <div className={NOTE}>{t("settings_unsupported")}</div>
          <Buttons>
            {again}
            {inHa}
          </Buttons>
        </>
      );
    if (saving)
      return (
        <div className={NOTE} role="status">
          {t("settings_reloading")}
        </div>
      );
    if (done !== undefined)
      return (
        <>
          <div className={NOTE} role="status">
            {t(done === 2 ? "settings_reloaded" : done ? "settings_reload_failed" : "settings_saved")}
          </div>
          <Buttons>
            {(done === 1 || done === 3) && inHa}
            {again}
            <Button size="sm" onClick={close}>
              {t("settings_back")}
            </Button>
          </Buttons>
        </>
      );
    if (step.type === "abort")
      return (
        <>
          <div className={NOTE}>{flow.tr(`options.abort.${step.reason}`) || step.reason}</div>
          <Buttons>{again}</Buttons>
        </>
      );
    if (step.type === "menu") return <Menu flow={flow} step={step} />;
    return <Form key={flow.round} flow={flow} step={step} />;
  };

  return (
    <section
      data-view="settings"
      className="absolute inset-0 z-20 flex flex-col bg-background text-foreground"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation(); // it closed this; it must not stop a reply as well
        close();
      }}
    >
      <div className="top flex h-[61px] flex-none items-center gap-1 border-b border-border px-3">
        <IconButton icon="mdi:close" label={t("close")} onClick={close} />
        <b className="flex-1 overflow-hidden text-[16px] font-bold text-ellipsis whitespace-nowrap">{title}</b>
      </div>
      <div
        className="body flex-1 overflow-y-auto overscroll-contain px-[max(16px,calc((100%-680px)/2))] pt-5 pb-8 [&>*+*]:mt-3.5"
        aria-busy={!!(busy || saving)}
      >
        {(step?.type === "form" || step?.type === "menu") && <Help text={flow.tr(`options.step.${id}.description`)} />}
        {content()}
      </div>
    </section>
  );
}

function Menu({ flow, step }: { flow: Flow; step: Step }) {
  const opts = step.menu_options ?? [];
  const list = Array.isArray(opts) ? opts.map((o) => [o, ""] as const) : Object.entries(opts);
  return (
    <div className="menu grid gap-2">
      {list.map(([id, label]) => (
        <Button
          key={id}
          variant="outline"
          className="justify-between rounded-xl bg-card px-3.5 py-3 text-start"
          disabled={flow.state.busy}
          onClick={() => void flow.send({ next_step_id: id })}
        >
          {flow.tr(`options.step.${step.step_id}.menu_options.${id}`) || label || id}
          <Icon icon="mdi:chevron-right" />
        </Button>
      ))}
    </div>
  );
}

function Form({ flow, step }: { flow: Flow; step: Step }) {
  const at = `options.step.${step.step_id}`;
  const base = step.errors?.["base"];
  return (
    <form
      noValidate
      className="[&>*+*]:mt-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        flow.submit();
      }}
    >
      {base && (
        <div className={ERROR} role="alert">
          {flow.tr(`options.error.${base}`) || base}
        </div>
      )}
      {step.data_schema?.map((f) =>
        f.type === "expandable" ? (
          <details
            key={f.name}
            open={!!f.expanded}
            className="rounded-xl border border-border bg-card px-3.5 open:pb-3.5 [&>*+*]:mt-3.5"
          >
            <summary className="cursor-pointer py-3 text-[14px] font-semibold">
              {flow.tr(`${at}.sections.${f.name}.name`) || f.name}
            </summary>
            <Help text={flow.tr(`${at}.sections.${f.name}.description`)} />
            {f.schema?.map((g) => (
              <FieldRow key={g.name} flow={flow} step={step} f={g} sec={f.name} />
            ))}
          </details>
        ) : (
          <FieldRow key={f.name} flow={flow} step={step} f={f} sec="" />
        ),
      )}
      <Buttons>
        <Button
          variant="outline"
          size="sm"
          disabled={flow.state.busy}
          onClick={() => {
            flow.drop();
            void flow.begin();
          }}
        >
          {t("settings_menu")}
        </Button>
        <Button type="submit" size="sm" disabled={flow.state.busy}>
          {t("settings_submit")}
        </Button>
      </Buttons>
    </form>
  );
}

function FieldRow({ flow, step, f, sec }: { flow: Flow; step: Step; f: Field; sec: string }) {
  const at = `options.step.${step.step_id}${sec ? `.sections.${sec}` : ""}`;
  const label = flow.tr(`${at}.data.${f.name}`) || f.name;
  const errors = (step.errors ?? {}) as Record<string, any>;
  const err: string | undefined = (sec && errors[sec]?.[f.name]) || errors[f.name];
  const src: Values = sec ? (flow.values[sec] ??= {}) : flow.values;
  const set = (x: unknown) => (src[f.name] = x);
  const id = `f-${sec}-${f.name}`;
  const row = "flex items-center gap-2.5 text-[14px]";
  return (
    <div className="f flex flex-col gap-1.5">
      {kind(f) === "boolean" ? (
        <label className={row}>
          <Checkbox defaultChecked={!!src[f.name]} onChange={(e) => set(e.target.checked)} />
          {label}
        </label>
      ) : (
        <>
          <label htmlFor={id} className={row}>
            {label}
          </label>
          <Box flow={flow} f={f} id={id} label={label} src={src} set={set} rawKey={`${sec}.${f.name}`} />
        </>
      )}
      <Help text={flow.tr(`${at}.data_description.${f.name}`)} />
      {err && <div className={ERROR}>{flow.tr(`options.error.${err}`) || err}</div>}
    </div>
  );
}

const WIDE = "w-full text-[14px]";
const TEXT = cn(WIDE, "min-h-[76px] resize-y p-2 text-foreground");

function Box(p: {
  flow: Flow;
  f: Field;
  id: string;
  label: string;
  src: Values;
  set: (x: unknown) => void;
  rawKey: string;
}) {
  const { flow, f, id, src, set } = p;
  const c = cfg(f);
  const val = src[f.name];
  switch (kind(f)) {
    case "number":
      return (
        <span className="flex items-center gap-2">
          <Input
            id={id}
            type="number"
            className={WIDE}
            min={c["min"]}
            max={c["max"]}
            step={c["step"] ?? "any"}
            defaultValue={val == null ? "" : String(val)}
            onChange={(e) => set(e.target.value === "" ? undefined : Number(e.target.value))}
          />
          {c["unit_of_measurement"] && (
            <span className="text-[13px] text-muted-foreground">{c["unit_of_measurement"]}</span>
          )}
        </span>
      );
    case "select": {
      const opts: { value: string; label: string }[] = (c["options"] ?? []).map((o: any) =>
        typeof o === "string" ? { value: o, label: o } : o,
      );
      const name = (o: { value: string; label: string }) =>
        (c["translation_key"] && flow.tr(`selector.${c["translation_key"]}.options.${o.value}`)) || o.label;
      if (c["custom_value"])
        return (
          <>
            <Input id={id} className={WIDE} list={`${id}l`} defaultValue={val ?? ""} onChange={(e) => set(e.target.value)} />
            <datalist id={`${id}l`}>
              {opts.map((o) => (
                <option key={o.value} value={o.value}>
                  {name(o)}
                </option>
              ))}
            </datalist>
          </>
        );
      if (c["mode"] === "list")
        return (
          <fieldset className="r flex flex-col gap-1.5" id={id} aria-label={p.label}>
            {opts.map((o) => (
              <label key={o.value} className="flex items-start gap-2.5 text-[14px]">
                <input
                  type="radio"
                  className="mt-[3px] mr-[3px] ml-[5px] accent-primary"
                  name={id}
                  defaultChecked={val === o.value}
                  onChange={() => set(o.value)}
                />
                {name(o)}
              </label>
            ))}
          </fieldset>
        );
      return (
        <NativeSelect id={id} className={WIDE} defaultValue={val ?? ""} onChange={(e) => set(e.target.value)}>
          {/* shows that nothing is chosen, and cannot be chosen again */}
          {val == null && <option value="" hidden />}
          {opts.map((o) => (
            <option key={o.value} value={o.value}>
              {name(o)}
            </option>
          ))}
        </NativeSelect>
      );
    }
    case "object":
      flow.raw[p.rawKey] ??= val == null ? "" : JSON.stringify(val, null, 2);
      return (
        <Textarea
          id={id}
          className={cn(TEXT, "json font-mono text-[12px]")}
          spellCheck={false}
          defaultValue={flow.raw[p.rawKey]}
          onChange={(e) => (flow.raw[p.rawKey] = e.target.value)}
        />
      );
    default:
      return c["multiline"] ? (
        <Textarea id={id} className={TEXT} defaultValue={val ?? ""} onChange={(e) => set(e.target.value)} />
      ) : (
        <Input
          id={id}
          className={WIDE}
          type={c["type"] ?? "text"}
          autoComplete={c["type"] === "password" ? "new-password" : "off"}
          defaultValue={val ?? ""}
          onChange={(e) => set(e.target.value)}
        />
      );
  }
}
