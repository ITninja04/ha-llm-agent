// What the panel keeps in this browser: unsent drafts, the chat that was open, and the
// panel settings. Every write may fail (private mode, storage full) and none may break a
// chat, so each one falls back to lasting until the page reloads.
import type { ConvSummary, Prefs } from "../types";

/** Unsent drafts by chat id ("" is a new chat), in one entry per Home Assistant user. */
export function drafts(key: string): Record<string, string> {
  try {
    const d = JSON.parse(localStorage.getItem(key) ?? "{}");
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

export function storeDrafts(key: string, d: Record<string, string>): void {
  try {
    if (Object.keys(d).length) localStorage.setItem(key, JSON.stringify(d));
    else localStorage.removeItem(key);
  } catch {
    // private mode or storage full: the draft lasts until the page reloads
  }
}

export function loadDraft(key: string, id: string | null): string {
  const text = drafts(key)[id ?? ""];
  return typeof text === "string" ? text : "";
}

export function saveDraft(key: string, id: string | null, text: string): void {
  const d = drafts(key);
  const k = id ?? "";
  if (text.trim()) d[k] = text;
  else if (k in d) delete d[k];
  else return;
  storeDrafts(key, d);
}

/** Forget drafts of chats that are gone (deleted here, elsewhere, or by retention). */
export function pruneDrafts(key: string, convs: ConvSummary[]): void {
  const d = drafts(key);
  const ids = new Set(convs.map((c) => c.id));
  const gone = Object.keys(d).filter((id) => id && !ids.has(id));
  for (const id of gone) delete d[id];
  if (gone.length) storeDrafts(key, d);
}

export const LAST_CONV_KEY = "llm-agent-last-chat";

export function lastConv(): string | null {
  try {
    return localStorage.getItem(LAST_CONV_KEY);
  } catch {
    return null;
  }
}

export function rememberConv(id: string | null): void {
  try {
    if (id) localStorage.setItem(LAST_CONV_KEY, id);
    else localStorage.removeItem(LAST_CONV_KEY);
  } catch {
    // private mode: the panel opens on a new chat next time
  }
}

export const PREFS_KEY = "llm-agent-prefs";

export const DEFAULT_PREFS: Prefs = {
  theme: "auto",
  size: "normal",
  compact: false,
  toolsOpen: false,
  showUsage: true,
  send: "enter",
  listOpen: true,
};

export function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return {
      ...DEFAULT_PREFS,
      ...(typeof saved === "object" && saved ? saved : {}),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // private mode or storage full: the setting lasts until the page reloads
  }
}
