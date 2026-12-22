// The Usage view: estimated spend per day, totals against the daily cap, tokens by
// provider and model, and what is left on each provider where a normal API key can
// read it. It takes the chat's place like the Changes and Notes views. Admin only; the
// server refuses everyone else, the panel only hides the button.
// The chart is plain SVG rather than a chart library: one bar per day is all it needs.
// The balance is asked for once when the view opens (the server keeps it five minutes);
// switching the range only reloads the usage, never the balance. Nothing polls.
// The turn log download sits here too: it is the per-turn record behind these totals
// (docs/TURN_LOG.md), fetched only when the button is pressed, since it can be MBs.
import { useEffect, useRef, useState } from "react";
import { usePanel, useStore } from "../chat/hooks";
import { Button } from "../components/ui/button";
import { Bar, Tab, View } from "../components/ui/view";
import { t } from "../i18n";
import { cn, errText } from "../lib/utils";

interface Row {
  provider_id: string;
  provider_type: string;
  provider_name: string | null;
  model: string;
  kind: "chat" | "review" | "task" | "earlier";
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  calls: number;
  unpriced: number;
  cost: number;
}

interface Data {
  today: string;
  since: string | null;
  series: { day: string; cost: number }[];
  totals: { today: number; week: number; month: number };
  all_time: { total: number; chats: number; chat_count: number; tasks: number };
  filled_from: string | null;
  cap: number;
  cap_used: number;
  breakdown: Row[];
}

interface Balance {
  name: string;
  status: "ok" | "no_api" | "local" | "error";
  billing_url: string | null;
  remaining?: number | null;
  limit?: number | null;
  usage_monthly?: number | null;
  error?: string;
}

type Format = ReturnType<typeof formats>;

function formats(language: string | undefined) {
  return {
    money: (v: number): string =>
      new Intl.NumberFormat(language, {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: v && Math.abs(v) < 1 ? 4 : 2,
      }).format(v),
    num: (v: number): string => new Intl.NumberFormat(language, { notation: "compact" }).format(v),
    /** A local day as the server names it ("2026-11-15"), shown in the user's language.
     * Formatted in UTC because the string is already the local day, not an instant. */
    date: (day: string): string => {
      const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
      return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: "UTC" }).format(Date.UTC(y, m - 1, d));
    },
  };
}

export function Usage() {
  const store = usePanel();
  const f = formats(useStore((s) => s.hass?.locale?.language));
  const [data, setData] = useState<Data>();
  const [balances, setBalances] = useState<Balance[]>([]);
  const [days, setDays] = useState(30);
  const [error, setError] = useState("");
  const [logNote, setLogNote] = useState("");
  const gen = useRef(0);

  /** Save the turn log as a .jsonl file. Built in the page from the WS reply: the panel
   * has no download URL of its own, and the log never leaves Home Assistant otherwise. */
  async function downloadLog(): Promise<void> {
    try {
      const r = await store.ws.sendMessagePromise<{ enabled: boolean; count: number; jsonl: string }>({
        type: "llm_agent/turn_log",
      });
      if (!r.count) {
        setLogNote(t(r.enabled ? "turn_log_empty" : "turn_log_off"));
        return;
      }
      const url = URL.createObjectURL(new Blob([r.jsonl], { type: "application/x-ndjson" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `llm-agent-turns-${new Date().toISOString().slice(0, 10)}.jsonl`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setLogNote(t("turn_log_saved", { count: r.count }));
    } catch (err) {
      setLogNote(t("usage_error", { error: errText(err) }));
    }
  }

  async function load(n: number): Promise<void> {
    const mine = ++gen.current; // a slower older range must not overwrite a newer one
    setDays(n);
    try {
      const next = await store.ws.sendMessagePromise<Data>({ type: "llm_agent/usage", days: n });
      if (mine !== gen.current) return;
      setData(next);
      setError("");
    } catch (err) {
      if (mine === gen.current) setError(errText(err));
    }
  }

  useEffect(() => {
    void load(30);
    void store.ws.sendMessagePromise<{ providers: Balance[] }>({ type: "llm_agent/balance" }).then(
      (r) => setBalances(r.providers),
      () => undefined, // the usage still shows; balances are a nice-to-have
    );
  }, []);

  return (
    <View name="usage">
      <Bar role="tablist">
        {[7, 30, 90].map((n) => (
          <Tab key={n} selected={days === n} onClick={() => void load(n)}>
            {t("usage_days", { n })}
          </Tab>
        ))}
      </Bar>
      {error && <Bar className="err text-destructive">{t("usage_error", { error })}</Bar>}
      {data && <Body u={data} f={f} />}
      {balances.map((x, i) => (
        <Bar key={i} className="bal">
          {balanceText(x, f)}
          {x.billing_url && (
            <a className="text-primary underline" href={x.billing_url} target="_blank" rel="noreferrer">
              {t("billing_page")}
            </a>
          )}
        </Bar>
      ))}
      <Bar className="tl">
        <span>{t("turn_log_about")}</span>
        {/* text only: an icon's svg here would sit after the chart's bars */}
        <Button variant="secondary" size="sm" onClick={() => void downloadLog()}>
          {t("turn_log_download")}
        </Button>
        {logNote && <span>{logNote}</span>}
      </Bar>
    </View>
  );
}

function balanceText(x: Balance, { money }: Format): string {
  if (x.status === "ok")
    return x.remaining != null && x.limit != null
      ? t("balance_left", { name: x.name, left: money(x.remaining), limit: money(x.limit) })
      : t("balance_no_limit", { name: x.name, month: money(x.usage_monthly ?? 0) });
  if (x.status === "error") return t("balance_error", { name: x.name, error: x.error ?? "" });
  return t(x.status === "local" ? "balance_local" : "balance_none", { name: x.name });
}

function Body({ u, f }: { u: Data; f: Format }) {
  const { money, date } = f;
  const all = u.all_time;
  const hint = t("usage_all_time_hint", { count: all.chat_count });
  const total = (label: string, v: number, title?: string) => (
    <div title={title}>
      {label}
      <b className="block text-[20px] font-semibold text-foreground">{money(v)}</b>
    </div>
  );
  return (
    <>
      <Bar className="tot gap-x-7 gap-y-3">
        {total(t("usage_today"), u.totals.today)}
        {total(t("usage_week"), u.totals.week)}
        {total(t("usage_month"), u.totals.month)}
        {total(t("usage_all_time"), all.total, hint)}
      </Bar>
      {u.cap > 0 && (
        <Bar>
          {t("usage_cap", {
            cap: money(u.cap),
            used: money(u.cap_used),
            pct: Math.round((u.cap_used / u.cap) * 100),
          })}
        </Bar>
      )}
      <Chart series={u.series} f={f} />
      <Bar>
        {u.since ? t(u.filled_from ? "usage_since_filled" : "usage_since", { date: date(u.since) }) : t("usage_none")}{" "}
        {hint} {t("usage_estimate")}
      </Bar>
      {u.breakdown.length > 0 && <Table rows={u.breakdown} f={f} />}
    </>
  );
}

function Chart({ series, f: { money, date } }: { series: Data["series"]; f: Format }) {
  const max = Math.max(...series.map((d) => d.cost), 0);
  const first = series[0];
  const last = series[series.length - 1];
  // Bars are 10 units apart in a 100 unit high box, stretched to the width: the box is
  // redrawn for 7, 30 or 90 days without measuring the element.
  return (
    <div className="ch border-b border-border px-5 py-3 text-[12px] text-muted-foreground" aria-label={t("usage_chart")}>
      {t("usage_chart")}: {money(max)}
      <svg
        className="my-1 block h-[140px] w-full"
        viewBox={`0 0 ${series.length * 10} 100`}
        preserveAspectRatio="none"
        role="img"
        aria-label={t("usage_chart")}
      >
        {series.map((d, i) => {
          const h = max > 0 && d.cost > 0 ? Math.max((d.cost / max) * 100, 1.5) : 0;
          return (
            <g key={d.day} className="group/day">
              <title>{`${date(d.day)}: ${money(d.cost)}`}</title>
              <rect className="h fill-transparent group-hover/day:fill-primary-soft" x={i * 10} y="0" width="10" height="100" />
              <rect className="b fill-primary" x={i * 10 + 1.5} y={100 - h} width="7" height={h} />
            </g>
          );
        })}
      </svg>
      <div className="flex justify-between">
        <span>{first && date(first.day)}</span>
        <span>{last && date(last.day)}</span>
      </div>
    </div>
  );
}

const CELL = "border-b border-border py-2 pr-5 pl-0 text-end whitespace-nowrap @max-[521px]:pr-3";
const FIRST = cn(CELL, "min-w-36 pl-5 text-start whitespace-normal wrap-anywhere");
/** A phone has room for model, in, out and cost; cached and calls give way, since cost is
 * what the view is for. */
const SPARE = cn(CELL, "@max-[521px]:hidden");
const SMALL = "block text-muted-foreground";

function Table({ rows, f: { money, num } }: { rows: Row[]; f: Format }) {
  const from = (r: Row) =>
    [
      r.provider_name ?? r.provider_type,
      ...(r.kind === "task" ? [t("usage_kind_task")] : r.kind === "review" ? [t("usage_kind_review")] : []),
    ].join(", ");
  const head = "font-medium text-muted-foreground";
  return (
    <div className="overflow-x-auto border-b border-border">
      <table className="w-full text-[13px]">
        <thead>
          <tr>
            <th className={cn(FIRST, head)}>{t("usage_model")}</th>
            <th className={cn(CELL, head)}>{t("usage_in")}</th>
            <th className={cn(CELL, head)}>{t("usage_out")}</th>
            <th className={cn(SPARE, head)}>{t("usage_col_cached")}</th>
            <th className={cn(SPARE, head)}>{t("usage_calls")}</th>
            <th className={cn(CELL, head)}>{t("usage_cost")}</th>
          </tr>
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {rows.map((r, i) =>
            r.kind === "earlier" ? (
              <tr key={i} className="earlier">
                <td className={FIRST}>
                  {t("usage_earlier")}
                  <small className={SMALL}>{t("usage_earlier_hint")}</small>
                </td>
                <td className={CELL} />
                <td className={CELL} />
                <td className={SPARE} />
                <td className={SPARE} />
                <td className={CELL}>{money(r.cost)}</td>
              </tr>
            ) : (
              <tr key={i} className={r.kind}>
                <td className={FIRST}>
                  {r.model}
                  <small className={SMALL}>{from(r)}</small>
                </td>
                <td className={CELL}>{num(r.input)}</td>
                <td className={CELL}>{num(r.output)}</td>
                <td className={SPARE} title={`${r.cache_read} / ${r.cache_write}`}>
                  {num(r.cache_read + r.cache_write)}
                </td>
                <td className={SPARE}>{r.calls}</td>
                <td className={CELL}>
                  {r.unpriced === r.calls ? t("usage_no_price") : money(r.cost)}
                  {r.unpriced > 0 && r.unpriced < r.calls && (
                    <small className={SMALL}>{t("usage_unpriced", { n: r.unpriced })}</small>
                  )}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
