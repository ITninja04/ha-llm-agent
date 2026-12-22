// A tool call in the chat: what it did, the reviewer's word on it, and while it waits, the
// question whether it may run. A suggested change to the home notes has a card of its own.
import { useEffect, useRef, useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/field";
import { Icon } from "../components/ui/icon";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import type { Item, ReviewVerdict } from "../types";
import { DashboardPreview } from "../views/preview";
import { argsLine, DIFF_ARGS, isMcp, NOTE_ARM_MS, REVIEW_WORDS, toolIcon, toolLabel } from "./format";
import { usePanel, useStore } from "./hooks";
import { Elapsed } from "./parts";

export type Tool = Extract<Item, { kind: "tool" }>;
type Answer = (approved: boolean, note?: string) => void;

const VERDICT = { approve: "success", deny: "destructive", ask: "primary" } as const;
/** What sits under the summary line inside the card. */
const INSIDE = "mx-3 mt-0 mb-2.5";

export function ToolCard({ item, onAnswer }: { item: Tool; onAnswer: Answer }) {
  const store = usePanel();
  const toolsOpen = useStore((s) => s.prefs.toolsOpen);
  const member = useStore((s) => s.member);
  const a = item.approval;
  if (a && !a.phoneOnly && item.name === "change_home_note") return <NoteSuggestion item={item} onAnswer={onAnswer} />;
  const waiting = item.status === "waiting";
  const args = Object.fromEntries(
    Object.entries(item.args ?? {}).filter(([k]) => !(a?.diff && DIFF_ARGS.has(k))),
  );
  return (
    <div
      className={cn(
        "tool relative min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-card text-[13.5px]",
        item.status,
        waiting &&
          "border-[color-mix(in_srgb,var(--primary)_55%,var(--border))] shadow-[0_0_0_3px_var(--ring),var(--elev-md)]",
        a?.risky && "risky",
        waiting &&
          a?.risky &&
          "border-[color-mix(in_srgb,var(--warning)_65%,var(--border))] shadow-[0_0_0_3px_color-mix(in_srgb,var(--warning)_25%,transparent),var(--elev-md)]",
      )}
    >
      {a && (
        <div
          className={cn(
            "flex items-center gap-2 border-b border-border bg-primary/10 px-3 py-[9px] text-[13px] font-semibold text-primary",
            a.risky && "bg-warning/13 text-[color-mix(in_srgb,var(--warning)_80%,var(--foreground))]",
          )}
        >
          <Icon icon={a.risky ? "mdi:shield-alert-outline" : "mdi:hand-back-right-outline"} />
          <span>
            {t("needs_approval")}
            {a.reason && (
              <span className="font-normal text-foreground">
                {" \u00b7 "}
                {a.reason}
              </span>
            )}
          </span>
        </div>
      )}
      <details open={!!a || toolsOpen} className="group/card">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-2.5 py-2 hover:bg-softer [&::-webkit-details-marker]:hidden">
          <span className="inline-flex size-[26px] flex-none items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon icon={toolIcon(item.name)} />
          </span>
          <span className="tool-name flex-none font-semibold capitalize">{toolLabel(item.name)}</span>
          <span className="tool-summary flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">
            {a?.summary ?? item.summary ?? argsLine(item.args)}
          </span>
          {item.undone && <Badge>{t("undone")}</Badge>}
          <ReviewTag review={item.review} reviewing={item.reviewing} />
          {item.status === "running" && <Elapsed />}
          <Status status={item.status} />
          {item.snapshotId && !item.undone && item.status === "ok" && !member && (
            <Button
              variant="outline"
              size="sm"
              className="undo flex-none"
              title={t("undo_title")}
              onClick={(e) => {
                e.preventDefault(); // the summary around it would open the card
                void store.undo(item);
              }}
            >
              {t("undo")}
            </Button>
          )}
          <Icon
            icon="mdi:chevron-down"
            size={18}
            className="flex-none text-muted-foreground transition-transform duration-150 group-open/card:rotate-180"
          />
        </summary>
        {isMcp(item.name) && (
          <div className={cn("full-name font-mono text-[12px] wrap-anywhere text-muted-foreground", INSIDE)}>{item.name}</div>
        )}
        {item.review && (
          <div className={cn(INSIDE, "flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2 text-[13px] text-foreground")}>
            <Icon
              icon="mdi:shield-check-outline"
              className={cn(
                "flex-none text-muted-foreground",
                item.review.decision === "deny" && "text-destructive",
                item.review.decision === "approve" && "text-success",
              )}
            />
            <span>
              <b>{item.review.model ? t("reviewer_model", { model: item.review.model }) : t("reviewer")}:</b>{" "}
              {item.review.reason || t(REVIEW_WORDS[item.review.decision])}
            </span>
          </div>
        )}
        {a?.diff && <Diff text={a.diff} />}
        {a && item.name === "save_dashboard" && <Preview config={item.args?.["config"]} />}
        {/* in full: what Approve runs must be visible */}
        {Object.keys(args).length > 0 && (
          <pre className={cn("args max-h-[260px] overflow-auto whitespace-pre-wrap", INSIDE)}>
            {JSON.stringify(args, null, 2)}
          </pre>
        )}
        {item.preview && !a && (
          <pre className={cn("result max-h-[260px] overflow-auto whitespace-pre-wrap", INSIDE)}>{item.preview}</pre>
        )}
      </details>
      {item.image && (
        <img className="snapshot mx-3 my-2 block max-w-[min(100%,480px)] rounded-lg" src={item.image} alt={t("camera_snapshot")} />
      )}
      {a && (a.phoneOnly ? <PhoneWait /> : <Approval onAnswer={onAnswer} />)}
    </div>
  );
}

const FOOT = "approval flex flex-wrap items-center gap-2 border-t border-border bg-softer px-3 py-2.5";

function PhoneWait() {
  return (
    <div className={cn(FOOT, "phone-wait text-[0.92em] text-muted-foreground")}>
      <Icon icon="mdi:cellphone-message" /> {t("phone_wait")}
    </div>
  );
}

function Approval({ onAnswer }: { onAnswer: Answer }) {
  const note = useRef<HTMLInputElement>(null);
  const answer = (approved: boolean) => onAnswer(approved, note.current?.value);
  return (
    <div className={FOOT}>
      <Input
        ref={note}
        className="min-w-[182px] flex-1 px-2.5 py-[7px]"
        placeholder={t("approval_note")}
        aria-label={t("approval_note")}
      />
      <Button
        variant="outline"
        className="hover:text-destructive hover:border-[color-mix(in_srgb,var(--destructive)_40%,var(--border))] hover:bg-destructive/10"
        onClick={() => answer(false)}
      >
        {t("deny")}
      </Button>
      <Button onClick={() => answer(true)}>{t("approve")}</Button>
    </div>
  );
}

export function Status({ status }: { status: Tool["status"] }) {
  switch (status) {
    case "running":
      return (
        <span
          className="size-[18px] flex-none animate-spin rounded-full border-2 border-accent border-t-primary"
          role="img"
          aria-label={t("running")}
        />
      );
    case "ok":
      return <Icon icon="mdi:check-circle" size={18} className="flex-none text-success" aria-label={t("done")} />;
    case "error":
      return <Icon icon="mdi:alert-circle" size={18} className="flex-none text-destructive" aria-label={t("failed")} />;
    case "waiting":
      return <Badge variant="primary">{t("waiting_for_you")}</Badge>;
  }
}

function ReviewTag({ review, reviewing }: { review: ReviewVerdict | undefined; reviewing: boolean | undefined }) {
  if (review)
    return (
      <Badge variant={VERDICT[review.decision] ?? "default"} title={review.reason}>
        {t(REVIEW_WORDS[review.decision] ?? "reviewer")}
      </Badge>
    );
  return reviewing ? <Badge variant="primary">{t("reviewing")}</Badge> : null;
}

const lines = (diff: string) => diff.replace(/\n+$/, "").split("\n");
const isAdded = (l: string) => l.startsWith("+") && !l.startsWith("+++");
const isRemoved = (l: string) => l.startsWith("-") && !l.startsWith("---");

function Diff({ text }: { text: string }) {
  return (
    <pre className={cn("diff", INSIDE)}>
      {lines(text).map((line, i) => (
        <span
          key={i}
          className={cn(
            "block",
            isAdded(line) && "add bg-success/9 text-success",
            isRemoved(line) && "del bg-destructive/9 text-destructive",
            line.startsWith("@@") && "text-muted-foreground",
          )}
        >
          {line || " "}
        </span>
      ))}
    </pre>
  );
}

function Preview({ config }: { config: unknown }) {
  const [open, setOpen] = useState(false);
  if (!config || typeof config !== "object") return null;
  return (
    <div className={cn(INSIDE, "px-3 pt-1.5 pb-2.5")}>
      <Button variant="outline" size="sm" className="gap-1" onClick={() => setOpen(!open)}>
        <Icon icon={open ? "mdi:eye-off-outline" : "mdi:eye-outline"} size={16} />
        {t(open ? "hide_preview" : "preview_dashboard")}
      </Button>
      {open && <DashboardPreview config={config} />}
    </div>
  );
}

/** A suggested change to the home notes: its own look and words, unlike an action approval. */
function NoteSuggestion({ item, onAnswer }: { item: Tool; onAnswer: Answer }) {
  // Save waits a moment, so it isn't clicked by habit.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), NOTE_ARM_MS);
    return () => clearTimeout(timer);
  }, [item.id]);
  const all = lines(item.approval?.diff ?? "");
  const pick = (is: (l: string) => boolean) => all.filter(is).map((l) => l.slice(1)).filter((l) => l.trim());
  const added = pick(isAdded);
  const removed = pick(isRemoved);
  const list = "note-lines mt-2 mb-0 ml-8 list-disc pl-[18px] [&>li]:my-[3px]";
  return (
    <div
      className="note-suggestion my-1.5 rounded-xl border-[1.5px] border-dashed border-[color-mix(in_srgb,var(--note)_60%,transparent)] bg-[color-mix(in_srgb,#fde68a_22%,var(--card))] px-3.5 py-3 [--note:#b45309] night:bg-[color-mix(in_srgb,#fbbf24_8%,var(--card))] night:[--note:#fbbf24]"
      role="group"
      aria-label={t("suggested_note")}
    >
      <div className="flex items-start gap-2.5 text-(--note)">
        <Icon icon="mdi:notebook-edit-outline" />
        <div>
          <strong className="block text-[14px]">{t("note_question")}</strong>
          <small className="mt-0.5 block text-muted-foreground">{t("note_explain")}</small>
        </div>
      </div>
      {added.length > 0 && (
        <ul className={cn(list, "add italic")}>
          {added.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
      {removed.length > 0 && (
        <>
          <div className="mt-2 ml-8 text-[12px] text-muted-foreground">{t("forget")}</div>
          <ul className={cn(list, "del text-muted-foreground line-through")}>
            {removed.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="outline" onClick={() => onAnswer(false)}>
          {t("note_no")}
        </Button>
        <Button
          variant="outline"
          className="note-save rounded-lg border-[1.5px] border-(--note) py-1.5 text-[15px] font-semibold text-(--note) hover:bg-transparent disabled:cursor-default disabled:opacity-45"
          disabled={!armed}
          title={t(armed ? "note_save_title" : "read_it_first")}
          onClick={() => onAnswer(true)}
        >
          {t("save_to_notes")}
        </Button>
      </div>
    </div>
  );
}
