// The Notes view: home notes and the knowledge base, each a list of separate items the
// household can switch off, edit or delete. It takes the chat's place like the Changes
// view. Admin only; the server refuses everyone else, the panel only hides the button.
// Every change answers with the whole state, so the room left is always the server's
// number and never worked out here.
import { useEffect, useRef, useState } from "react";
import { usePanel } from "../chat/hooks";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox, Input, Textarea } from "../components/ui/field";
import { Bar, Empty, Tab, View } from "../components/ui/view";
import { t } from "../i18n";
import { cn, errText } from "../lib/utils";

interface Item {
  id: string;
  text?: string;
  title?: string;
  summary?: string;
  body?: string;
  enabled?: boolean;
  updated?: number;
  added_by?: string;
}

interface Data {
  notes: Item[];
  knowledge: Item[];
  room: number;
  note_max: number;
}

export function Notes() {
  const store = usePanel();
  const [data, setData] = useState<Data>();
  const [kb, setKb] = useState(false);
  // the item being edited (id "" for a new one), and the item asking "Delete?"
  const [edit, setEdit] = useState<Item>();
  const [del, setDel] = useState("");
  const [error, setError] = useState("");

  const close = () => {
    setEdit(undefined);
    setDel("");
  };

  /** False when the server refused it. */
  async function call(type: string, msg: Record<string, unknown> = {}): Promise<boolean> {
    const get = (type: string, msg = {}) =>
      store.ws.sendMessagePromise<Data>({ type: "llm_agent/home_notes" + type, ...msg });
    try {
      setData(await get(type, msg));
      close();
      setError("");
      return true;
    } catch (err) {
      setError(errText(err));
      // changed elsewhere (an approved AI suggestion, another window): show what is
      // stored now, and keep the message saying why the edit was not saved
      if ((err as { code?: string }).code === "changed") {
        setData(await get(""));
        close();
      }
      return false;
    }
  }

  useEffect(() => void call(""), []);

  /** A save or delete of `i`, naming the version it started from. */
  const change = (type: string, i: Item, fields: object = {}) =>
    call(type, {
      kind: kb ? "knowledge" : "note",
      ...(i.id ? { item_id: i.id, base: i.updated } : {}),
      ...fields,
    });

  const items = (kb ? data?.knowledge : data?.notes) ?? [];
  const editor = edit && (
    <Editor
      key={edit.id}
      item={edit}
      kb={kb}
      max={data?.note_max ?? 300}
      onSave={(fields) => void change("/save", edit, fields)}
      onCancel={() => setEdit(undefined)}
    />
  );
  const tab = (on: boolean, label: "notes_tab" | "knowledge_tab") => (
    <Tab
      selected={on === kb}
      onClick={() => {
        setKb(on);
        close();
        setError("");
      }}
    >
      {t(label)}
    </Tab>
  );

  return (
    <View name="notes">
      <Bar role="tablist">
        {tab(false, "notes_tab")}
        {tab(true, "knowledge_tab")}
        <span className="flex-1 text-end">{kb || !data ? "" : t("characters_left", { count: data.room })}</span>
        <Button size="sm" onClick={() => setEdit({ id: "", text: "", title: "", summary: "", body: "" })}>
          {t("add")}
        </Button>
      </Bar>
      <Bar>{t(kb ? "knowledge_hint" : "notes_hint")}</Bar>
      {error && <Bar className="err text-destructive">{error}</Bar>}
      {edit?.id === "" && editor}
      {data && !items.length && !edit && <Empty>{t("notes_none")}</Empty>}
      {items.map((i) =>
        edit?.id === i.id ? (
          editor
        ) : (
          <Bar key={i.id} className={cn("row", !i.enabled && "off")}>
            <Switch on={!!i.enabled} onSwitch={(enabled) => change("/save", i, { enabled })} />
            <div className={cn("min-w-48 flex-1 wrap-anywhere text-foreground", !i.enabled && "opacity-55")}>
              {kb ? (
                <>
                  <b>{i.title}</b> {i.summary}
                </>
              ) : (
                i.text
              )}{" "}
              {i.added_by === "agent" && <Badge>{t("note_from_ai")}</Badge>}
            </div>
            {del === i.id ? (
              <>
                <span className="err text-destructive">{t("delete_confirm")}</span>
                <Button variant="destructive" size="sm" onClick={() => void change("/delete", i)}>
                  {t("delete")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDel("")}>
                  {t("cancel")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEdit(i);
                    setDel("");
                    setError("");
                  }}
                >
                  {t("edit")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDel(i.id)}>
                  {t("delete")}
                </Button>
              </>
            )}
          </Bar>
        ),
      )}
    </View>
  );
}

/** The item's checkbox. It switches at once and goes back if the server refuses, rather
 * than staying put until the answer comes. */
function Switch({ on, onSwitch }: { on: boolean; onSwitch: (on: boolean) => Promise<boolean> }) {
  const [pending, setPending] = useState<boolean>();
  return (
    <Checkbox
      aria-label={t("note_enabled")}
      title={t("note_enabled")}
      checked={pending ?? on}
      onChange={(e) => {
        setPending(e.target.checked);
        void onSwitch(e.target.checked).finally(() => setPending(undefined));
      }}
    />
  );
}

function Editor(p: {
  item: Item;
  kb: boolean;
  max: number;
  onSave: (fields: Partial<Item>) => void;
  onCancel: () => void;
}) {
  // written while typing and read on save; nothing on screen follows it
  const draft = useRef<Partial<Item>>(
    p.kb ? { title: p.item.title, summary: p.item.summary, body: p.item.body } : { text: p.item.text },
  );
  const field = (key: "text" | "title" | "summary" | "body", label: string, maxLength: number) => ({
    className: "flex-[1_1_100%]",
    "aria-label": label,
    placeholder: label,
    maxLength,
    defaultValue: p.item[key] ?? "",
    onChange: (e: { target: { value: string } }) => {
      draft.current[key] = e.target.value;
    },
  });
  return (
    <Bar className="row ed">
      {p.kb ? (
        <>
          <Input {...field("title", t("knowledge_title"), 80)} />
          <Input {...field("summary", t("knowledge_summary"), 200)} />
          <Textarea rows={14} {...field("body", t("knowledge_body"), 20000)} />
        </>
      ) : (
        <Textarea rows={2} {...field("text", t("notes_placeholder"), p.max)} aria-label={t("home_notes")} />
      )}
      <Button size="sm" onClick={() => p.onSave(draft.current)}>
        {t("save")}
      </Button>
      <Button variant="outline" size="sm" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </Bar>
  );
}
