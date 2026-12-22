// The person's own requests for the "/" menu: add, change, delete. It takes the chat's
// place like the other views, and is opened from the menu itself. Members have it too, so
// unlike Notes it has its own way back: they have no view buttons in the header.
import { useState } from "react";
import { usePanel, useStore } from "../chat/hooks";
import { Button } from "../components/ui/button";
import { Input, Textarea } from "../components/ui/field";
import { Bar, Empty, View } from "../components/ui/view";
import { t } from "../i18n";
import { errText } from "../lib/utils";
import type { SavedPrompt } from "../types";

const NEW: SavedPrompt = { id: "", name: "", text: "" };

export function Prompts() {
  const store = usePanel();
  const prompts = useStore((s) => s.prompts);
  const [edit, setEdit] = useState<SavedPrompt>();
  const [del, setDel] = useState("");
  const [error, setError] = useState("");

  /** Every change answers with the whole list. */
  async function call(type: "save" | "delete", msg: Record<string, unknown>): Promise<void> {
    try {
      store.prompts = await store.ws.sendMessagePromise<SavedPrompt[]>({ type: `llm_agent/prompts/${type}`, ...msg });
      setEdit(undefined);
      setDel("");
      setError("");
    } catch (err) {
      setError(errText(err));
    }
  }

  const editor = edit && (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void call("save", { ...(edit.id ? { prompt_id: edit.id } : {}), name: edit.name, text: edit.text });
      }}
    >
      <Bar className="row ed">
        <Input
          className="flex-[1_1_100%]"
          aria-label={t("prompt_name")}
          placeholder={t("prompt_name")}
          maxLength={60}
          autoFocus
          value={edit.name}
          onChange={(e) => setEdit({ ...edit, name: e.target.value })}
        />
        <Textarea
          className="flex-[1_1_100%]"
          rows={4}
          aria-label={t("prompt_text")}
          placeholder={t("prompt_text")}
          maxLength={4000}
          value={edit.text}
          onChange={(e) => setEdit({ ...edit, text: e.target.value })}
        />
        <Button
          type="submit"
          size="sm"
          disabled={!edit.name.trim() || !edit.text.trim()}
          className="disabled:cursor-default disabled:opacity-45"
        >
          {t("save")}
        </Button>
        <Button variant="outline" size="sm" onClick={() => setEdit(undefined)}>
          {t("cancel")}
        </Button>
      </Bar>
    </form>
  );

  return (
    <View name="prompts">
      <Bar>
        <span className="min-w-48 flex-1">{t("prompts_hint")}</span>
        <Button
          size="sm"
          onClick={() => {
            setEdit(NEW);
            setError("");
          }}
        >
          {t("add")}
        </Button>
        <Button variant="outline" size="sm" onClick={() => (store.showChanges = false)}>
          {t("close")}
        </Button>
      </Bar>
      {error && <Bar className="err text-destructive">{error}</Bar>}
      {edit?.id === "" && editor}
      {!prompts.length && !edit && <Empty>{t("prompts_none")}</Empty>}
      {prompts.map((p) =>
        edit?.id === p.id ? (
          <div key={p.id}>{editor}</div>
        ) : (
          <Bar key={p.id} className="row">
            <div className="min-w-48 flex-1 wrap-anywhere text-foreground">
              <b>{p.name}</b> <span className="text-muted-foreground">{p.text}</span>
            </div>
            {del === p.id ? (
              <>
                <span className="err text-destructive">{t("delete_confirm")}</span>
                <Button variant="destructive" size="sm" onClick={() => void call("delete", { prompt_id: p.id })}>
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
                    setEdit(p);
                    setDel("");
                    setError("");
                  }}
                >
                  {t("edit")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDel(p.id)}>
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
