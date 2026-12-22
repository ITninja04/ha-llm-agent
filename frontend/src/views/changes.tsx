// The Changes view: every change the assistant made, across all chats, read from the
// audit log by llm_agent/changes. Admin only; the server refuses everyone else, this
// file only hides the button. Undo reuses llm_agent/undo, so a change undone here shows
// as undone in its chat too.
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { usePanel, useStore } from "../chat/hooks";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input, NativeSelect } from "../components/ui/field";
import { Bar, Empty, View } from "../components/ui/view";
import { has, t } from "../i18n";
import { errText } from "../lib/utils";
import type { Hass } from "../types";

interface Change {
  time: number;
  conversation_id: string | null;
  chat_title: string | null;
  user_id: string | null;
  user_name: string | null;
  tool: string;
  args: string;
  approval: keyof typeof APPROVAL | null;
  ok: boolean;
  detail: string;
  snapshot_id: string | null;
  undo: "available" | "undone" | "gone" | null;
}

interface Page {
  changes: Change[];
  cursor: string | null;
  chats?: { id: string; title: string }[];
  users?: { id: string; name: string }[];
}

/** Home Assistant's profile settings for how times are shown. */
type LocaleHass = Hass & {
  locale?: { language: string; time_zone?: string; time_format?: string };
  config?: { time_zone?: string };
};

const APPROVAL = {
  asked: "changes_asked",
  auto: "changes_auto",
  rule: "changes_rule",
  reviewer: "reviewer_approved",
  denied: "denied",
} as const;

export function Changes() {
  const store = usePanel();
  const part = <T,>(pick: (h: LocaleHass) => T) => useStore((s) => (s.hass ? pick(s.hass as LocaleHass) : undefined));
  const language = part((h) => h.locale?.language);
  const timeFormat = part((h) => h.locale?.time_format);
  // The zone times are shown in: the server's when the profile says so, else the
  // browser's (Home Assistant's own rule for its "time zone" profile setting).
  const zone = part((h) => (h.locale?.time_zone === "server" ? h.config?.time_zone : undefined));
  const [page, setPage] = useState<Page>({ changes: [], cursor: null });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  // read only when a query is sent, and never drawn
  const filters = useRef({ from: "", to: "", chat: "", user: "", text: "" });
  const gen = useRef(0);
  const timer = useRef<number>(undefined);

  async function load(more = false): Promise<void> {
    const mine = ++gen.current; // a slower older query must not overwrite a newer one
    const f = filters.current;
    setLoading(true);
    try {
      const next = await store.ws.sendMessagePromise<Page>({
        type: "llm_agent/changes",
        since: f.from ? dayStart(f.from, 0, zone) : null,
        until: f.to ? dayStart(f.to, 1, zone) - 0.001 : null,
        conversation_id: f.chat || null,
        user_id: f.user || null,
        text: f.text,
        cursor: more ? page.cursor : null,
      });
      if (mine !== gen.current) return;
      setPage((p) => ({ ...p, ...next, changes: more ? [...p.changes, ...next.changes] : next.changes }));
      setError("");
    } catch (err) {
      if (mine !== gen.current) return;
      setError(errText(err));
    }
    setLoading(false);
  }

  useEffect(() => {
    void load();
    return () => clearTimeout(timer.current);
  }, []);

  const set = (key: keyof typeof filters.current) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    filters.current[key] = e.target.value;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void load(), key === "text" ? 300 : 0);
  };

  async function undo(r: Change): Promise<void> {
    if (!confirm(t("confirm_undo", { name: r.detail || r.tool }))) return;
    try {
      await store.ws.sendMessagePromise({
        type: "llm_agent/undo",
        snapshot_id: r.snapshot_id,
        ...(r.conversation_id ? { conversation_id: r.conversation_id } : {}),
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    await load();
  }

  const fmt = (time: number): string =>
    new Intl.DateTimeFormat(language, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: zone,
      ...(timeFormat === "12" || timeFormat === "24" ? { hour12: timeFormat === "12" } : {}),
    }).format(time * 1000);

  return (
    <View name="changes">
      <Bar className="py-3">
        <Input type="date" className="text-foreground" aria-label={t("changes_from")} title={t("changes_from")} onChange={set("from")} />
        <Input type="date" className="text-foreground" aria-label={t("changes_to")} title={t("changes_to")} onChange={set("to")} />
        <NativeSelect className="text-foreground" aria-label={t("conversation")} onChange={set("chat")}>
          <option value="">{t("changes_all_chats")}</option>
          {page.chats?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title || t("new_chat")}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect className="text-foreground" aria-label={t("changes_user")} onChange={set("user")}>
          <option value="">{t("changes_everyone")}</option>
          {page.users?.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </NativeSelect>
        <Input
          type="search"
          className="min-w-[140px] flex-1 text-foreground"
          placeholder={t("changes_search")}
          aria-label={t("changes_search")}
          onChange={set("text")}
        />
      </Bar>
      {error ? (
        <Empty>{t("changes_error", { error })}</Empty>
      ) : (
        !loading && !page.changes.length && <Empty>{t("changes_none")}</Empty>
      )}
      {page.changes.map((r, i) => (
        <Row key={i} r={r} time={fmt(r.time)} onUndo={() => void undo(r)} />
      ))}
      {page.cursor && (
        <Bar className="py-3">
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void load(true)}>
            {t("changes_more")}
          </Button>
        </Bar>
      )}
    </View>
  );
}

function Row({ r, time, onUndo }: { r: Change; time: string; onUndo: () => void }) {
  const store = usePanel();
  const key = `tool_${r.tool}`;
  const cut = "overflow-hidden text-ellipsis whitespace-nowrap";
  return (
    <div className="row changes-row border-b border-border px-5 py-2.5 text-[13px] text-muted-foreground">
      <span className={`t [grid-area:t] ${cut}`}>{time}</span>
      <span className="c [grid-area:c]">
        {r.conversation_id && (
          <button
            type="button"
            className="link min-w-0 cursor-pointer text-start wrap-anywhere text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={() => void store.open(r.conversation_id!)}
          >
            {r.chat_title ?? t("changes_deleted_chat")}
          </button>
        )}
      </span>
      <span className={`u [grid-area:u] ${cut}`}>
        {r.user_name ?? (r.user_id ? r.user_id.slice(0, 8) : t("changes_no_user"))}
      </span>
      <div className="w flex items-baseline gap-1.5 [grid-area:w]">
        <b className="what flex-none font-medium text-foreground">{has(key) ? t(key) : r.tool.replace(/_/g, " ")}</b>
        <code className={`flex-1 font-mono text-[12px] ${cut}`} title={r.args}>
          {r.args}
        </code>
      </div>
      <div className="o flex flex-wrap items-center gap-1.5 [grid-area:o]">
        {r.approval && (
          <Badge variant={r.approval === "denied" ? "bad" : "default"}>{t(APPROVAL[r.approval])}</Badge>
        )}
        {r.approval !== "denied" && <Badge variant={r.ok ? "default" : "bad"}>{t(r.ok ? "done" : "failed")}</Badge>}
        <span>{r.detail}</span>
        {r.undo === "undone" && <Badge>{t("undone")}</Badge>}
        {r.undo === "gone" && <Badge title={t("changes_undo_gone_title")}>{t("changes_undo_gone")}</Badge>}
        {r.undo === "available" && (
          <Button variant="outline" size="sm" title={t("undo_title")} onClick={onUndo}>
            {t("undo")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The start of a calendar day (plus `add` days) in a time zone, in epoch seconds.
 * The browser has no "midnight in zone X" call, so the offset is read back from Intl
 * and applied twice, which settles it on days when the offset itself changes. */
function dayStart(date: string, add: number, zone?: string): number {
  const [y, m, d] = date.split("-").map(Number);
  if (!zone) return new Date(y, m - 1, d + add).getTime() / 1000;
  const wall = Date.UTC(y, m - 1, d + add);
  const at = wall - offset(wall - offset(wall, zone), zone);
  return at / 1000;
}

function offset(ms: number, zone: string): number {
  const n: Record<string, number> = {};
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(ms))
    n[p.type] = +p.value;
  return Date.UTC(n.year, n.month - 1, n.day, n.hour, n.minute, n.second) - Math.floor(ms / 1000) * 1000;
}
