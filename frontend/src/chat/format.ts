// Words, names and icons for what the chat shows. Nothing here holds state or draws.
import { has, type Key, t } from "../i18n";
import type { ConvSummary, Hass, Item, Mention, ModelSuggestion, StoredMessage } from "../types";

export const CONTINUABLE = new Set(["length", "tool_limit", "cancelled", "spend_cap"]);

// Arguments a preview diff shows in full (same list as the server's phone text).
export const DIFF_ARGS = new Set(["config", "content", "old", "new", "text", "body"]);

export const REVIEW_WORDS = {
  approve: "reviewer_approved",
  deny: "reviewer_denied",
  ask: "reviewer_unsure",
} as const;

// The modes the composer offers. A member's chat never skips an approval, so it is
// offered only the modes that do not (the server checks too: websocket._mode_refused).
export const CHAT_MODES = ["ask_all", "ask_risky", "accept_edits", "reviewer", "autopilot", "yolo", "read_only", "planning"];

export const MEMBER_MODES = ["ask_all", "ask_risky", "read_only", "planning"];

export const MEMBER_DOWNGRADED = new Set(["autopilot", "reviewer", "yolo", "accept_edits"]);

export const MODE_ICONS: Record<string, string> = {
  ask_all: "mdi:hand-back-right-outline",
  ask_risky: "mdi:shield-check-outline",
  accept_edits: "mdi:file-document-edit-outline",
  reviewer: "mdi:account-eye-outline",
  autopilot: "mdi:airplane",
  yolo: "mdi:rocket-launch-outline",
  read_only: "mdi:eye-outline",
  planning: "mdi:format-list-numbered",
};

// Rows the model list draws at once. OpenRouter offers about 400 models; drawing them
// all on a phone for each letter typed is slow, and nobody scrolls that far.
export const MODEL_ROWS = 60;

export const NOTE_ARM_MS = 1500;

export const MAX_MENTIONS = 8;

/** Starter requests for the empty chat, using this home's own area names. */
export function welcomeTips(hass: any, member = false): { text: string; icon: string }[] {
  const areas = Object.values(hass?.areas ?? {})
    .map((a: any) => String(a.name ?? ""))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const room = areas[0] ?? t("living_room");
  const energy = Object.values(hass?.states ?? {}).some(
    (s: any) => s.attributes?.device_class === "energy",
  );
  if (member)
    return [
      { text: t("tip_lights", { room }), icon: "mdi:lightbulb-group-outline" },
      { text: t("tip_anything_on"), icon: "mdi:power" },
      { text: t("tip_temperature"), icon: "mdi:thermometer" },
    ];
  return [
    { text: t("tip_lights", { room }), icon: "mdi:lightbulb-group-outline" },
    { text: t("tip_dashboard_room", { room }), icon: "mdi:view-dashboard-outline" },
    {
      text: t("tip_dashboard_all"),
      icon: "mdi:view-dashboard-edit-outline",
    },
    {
      text: t("tip_automation"),
      icon: "mdi:robot-outline",
    },
    energy
      ? { text: t("tip_energy"), icon: "mdi:lightning-bolt-outline" }
      : { text: t("tip_unavailable"), icon: "mdi:stethoscope" },
    { text: t("tip_batteries"), icon: "mdi:battery-alert-variant-outline" },
  ];
}

/** Entities, areas and devices whose id or name contains `q`, best matches first.
 * Inserting exact ids saves the model a search and avoids picking the wrong device. */
export function findMentions(hass: Hass, q: string): Mention[] {
  const needle = q.toLowerCase();
  const scored: [number, Mention][] = [];
  const add = (m: Mention, id: string) => {
    const name = m.label.toLowerCase();
    const key = id.toLowerCase();
    let score: number;
    if (!needle) score = 3;
    else if (name.startsWith(needle) || key.startsWith(needle)) score = 0;
    else if (name.includes(needle) || key.includes(needle)) score = 1;
    else return;
    scored.push([score, m]);
  };
  for (const a of Object.values(hass.areas ?? {})) {
    add(
      {
        kind: "area",
        label: a.name,
        insert: `area_id:${a.area_id}`,
        detail: a.area_id,
      },
      a.area_id,
    );
  }
  for (const d of Object.values(hass.devices ?? {})) {
    const name = d.name_by_user || d.name;
    if (!name) continue;
    add(
      {
        kind: "device",
        label: name,
        insert: `device_id:${d.id} (${name})`,
        detail: "device",
      },
      name,
    );
  }
  for (const st of Object.values(hass.states ?? {})) {
    const name = st.attributes.friendly_name || st.entity_id;
    add(
      {
        kind: "entity",
        label: name,
        insert: st.entity_id,
        detail: st.entity_id,
      },
      st.entity_id,
    );
  }
  scored.sort((x, y) => x[0] - y[0] || x[1].label.localeCompare(y[1].label));
  return scored.slice(0, MAX_MENTIONS).map(([, m]) => m);
}

/** A chat as Markdown: messages, and each tool call with its result. */
export function toMarkdown(title: string, items: Item[]): string {
  const out = [`# ${chatName(title)}`, ""];
  for (const item of items) {
    if (item.kind === "user") {
      const n = item.images?.length || item.photos || 0;
      const parts = [
        ...(n ? [photoCount(n)] : []),
        ...(item.files ?? []).map((f) => f.name),
      ];
      const note = parts.length ? ` _(${parts.join(", ")})_` : "";
      out.push(`**${t("you")}:** ${item.text}${note}`, "");
    }
    else if (item.kind === "assistant" && item.text) out.push(item.text, "");
    else if (item.kind === "notice") out.push(`> ${item.text}`, "");
    else if (item.kind === "tool") {
      const mark =
        item.status === "ok" ? "\u2713" : item.status === "error" ? "\u2717" : "\u2026";
      out.push(
        `- ${mark} \`${item.name}\`${item.summary ? `: ${item.summary}` : ""}`,
        "",
      );
    }
  }
  return out.join("\n");
}

export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

export function toItems(messages: StoredMessage[]): Item[] {
  const items: Item[] = [];
  const calls = new Map<
    string,
    { name: string; args: Record<string, unknown> }
  >();
  for (const m of messages) {
    if (m.role === "user")
      items.push({
        kind: "user",
        text: m.content,
        photos: m.photos,
        files: m.files,
        page: m.page,
      });
    else if (m.role === "assistant") {
      if (m.content) items.push({ kind: "assistant", text: m.content });
      for (const c of m.tool_calls)
        calls.set(c.id, { name: c.name, args: c.args });
    } else {
      const call = calls.get(m.tool_call_id);
      items.push({
        kind: "tool",
        id: m.tool_call_id,
        name: m.name,
        args: call?.args ?? {},
        status: m.ok ? "ok" : "error",
        summary: m.summary || (m.decision === "denied" ? t("denied") : ""),
        preview: m.preview,
        snapshotId: m.snapshot_id,
        undone: m.undone,
        changed: m.ok && !!m.decision,
        review: m.review ?? undefined,
        question: m.question,
        sources: m.sources,
      });
    }
    if (m.role !== "user") for (const n of m.manager ?? []) items.push({ kind: "notice", ...n });
  }
  return items;
}

export function toolIcon(name: string): string {
  if (name === "shell") return "mdi:console";
  if (name === "call_service") return "mdi:play-circle-outline";
  if (name === "ask_user") return "mdi:comment-question-outline";
  if (name === "undo") return "mdi:undo";
  if (name === "system") return "mdi:cog-outline";
  if (name === "ha_websocket") return "mdi:api";
  if (name === "integrations") return "mdi:puzzle-outline";
  if (name === "read_reference") return "mdi:book-open-variant";
  if (name === "render_template") return "mdi:code-braces";
  if (name === "get_history") return "mdi:chart-timeline-variant";
  if (name === "web_fetch") return "mdi:web";
  if (name === "web_search") return "mdi:magnify";
  if (name === "camera_snapshot") return "mdi:cctv";
  if (name === "get_traces") return "mdi:transit-connection-variant";
  if (name === "get_logbook") return "mdi:history";
  if (name === "read_log") return "mdi:text-box-search-outline";
  if (name.includes("dashboard")) return "mdi:view-dashboard-outline";
  if (name.includes("config_item")) return "mdi:robot-outline";
  if (name.includes("file")) return "mdi:file-document-outline";
  if (
    name.includes("area") ||
    name.includes("device") ||
    name.includes("registry")
  )
    return "mdi:devices";
  if (name.includes("entit") || name.includes("service"))
    return "mdi:format-list-bulleted";
  return "mdi:wrench-outline";
}

/** The start of an MCP tool's name (tools/mcp.py): "mcp_", then the id Home Assistant gave
 * the server, which says nothing to a person. */
const MCP_START = /^mcp_(?:(?:[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{32})_)?/;

export const isMcp = (name: string): boolean => name.startsWith("mcp_");

/** A built-in tool's name in the user's language; an MCP tool's without its server's id,
 * and unknown tools as they are. */
export function toolLabel(name: string): string {
  const key = `tool_${name}`;
  return has(key) ? t(key) : (name.replace(MCP_START, "") || name).replace(/_+/g, " ").trim();
}

/** The server names a chat "New chat" until its first message gives it a title. */
export function chatName(title: string): string {
  return title === "New chat" ? t("new_chat") : title;
}

export function photoCount(n: number): string {
  return n === 1 ? t("one_photo") : t("n_photos", { count: n });
}

export function greeting(): string {
  const h = new Date().getHours();
  return t(
    h < 5
      ? "greeting_evening"
      : h < 12
        ? "greeting_morning"
        : h < 18
          ? "greeting_afternoon"
          : "greeting_evening",
  );
}

/** Chats grouped by when they were last used; search results stay in one group. */
export function groupByDay(
  list: ConvSummary[],
  flat: boolean,
): [Key | "", ConvSummary[]][] {
  if (flat) return [["", list]];
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime() / 1000;
  const bounds: [Key, number][] = [
    ["today", today],
    ["yesterday", today - 86400],
    ["previous_7", today - 7 * 86400],
    ["previous_30", today - 30 * 86400],
    ["older", -Infinity],
  ];
  const groups: [Key | "", ConvSummary[]][] = [];
  for (const c of list) {
    const label = bounds.find(([, t]) => c.updated >= t)![0];
    const g = groups.find(([l]) => l === label);
    if (g) g[1].push(c);
    else groups.push([label, [c]]);
  }
  return groups;
}

export function argsLine(args: Record<string, unknown>): string {
  const s = Object.entries(args)
    .filter(([k]) => !k.startsWith("_"))
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ");
  return s.length > 120 ? `${s.slice(0, 117)}\u2026` : s;
}

export function fmtTokens(n: number): string {
  return n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : String(n);
}

export function chatModeName(mode: string): string {
  return has(`chat_mode_${mode}`) ? t(`chat_mode_${mode}` as Key) : mode;
}

/** Price per million tokens, input / output, where the provider or our table knows it. */
export function modelPrice(m: ModelSuggestion): string {
  if (m.input == null || m.output == null) return "";
  if (!m.input && !m.output) return t("model_free");
  const fmt = (n: number) => `$${Number(n.toPrecision(3))}`;
  return `${fmt(m.input)} / ${fmt(m.output)}`;
}

export function modeName(mode?: string): string {
  const key = (
    {
      ask_all: "mode_ask_all",
      ask_risky: "mode_ask_risky",
      reviewer: "mode_reviewer",
      autopilot: "mode_autopilot",
      yolo: "mode_yolo",
      read_only: "mode_read_only",
    } as Record<string, Key>
  )[mode ?? ""];
  return key ? t(key) : "";
}

/** Copy to the clipboard. The Clipboard API only exists on https and localhost, and many
 * Home Assistant installs are plain http on the LAN, so fall back to the older copy
 * command there instead of failing. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
