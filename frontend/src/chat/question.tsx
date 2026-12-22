// A question the assistant asked, with answers to tap. It stands outside the folded steps
// like an approval, but it is not one: nothing chosen here lets the assistant do anything.
//
// The question and the choices are the model's words, and what it read on the web may have
// put them there. They are drawn as plain text, never as Markdown.
import { useState } from "react";
import { OptionList } from "../components/assistant-ui/option-list";
import { useReceiptFocus } from "../components/assistant-ui/receipt-focus";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/field";
import { Icon } from "../components/ui/icon";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import type { Answer, Question } from "../types";

/** The server's limit (tools/ask.py MAX_ANSWER). */
const MAX_ANSWER = 500;

export function QuestionCard(p: { question: Question; open: boolean; onAnswer: (answer: Answer) => void }) {
  const { question: q, open } = p;
  const [text, setText] = useState("");
  const { receiptRef, focusHandlers } = useReceiptFocus<HTMLDivElement>();
  return (
    <div
      ref={receiptRef}
      tabIndex={-1}
      role="group"
      aria-label={q.question}
      {...focusHandlers}
      className={cn(
        "question min-w-0 flex-1 rounded-xl border border-border bg-card px-3 py-2.5 text-[13.5px] outline-none",
        open &&
          "border-[color-mix(in_srgb,var(--primary)_55%,var(--border))] shadow-[0_0_0_3px_var(--ring),var(--elev-md)]",
      )}
    >
      <div className="mb-2 flex items-start gap-2.5">
        <Icon icon="mdi:comment-question-outline" className="mt-px flex-none text-primary" />
        <strong className="min-w-0 text-[14px] leading-5 font-semibold wrap-anywhere">{q.question}</strong>
      </div>
      {(open || q.choice !== undefined) && (
        <OptionList
          aria-label={q.question}
          options={q.choices.map((c, i) => ({ id: String(i), ...c }))}
          choice={q.choice === undefined ? undefined : String(q.choice)}
          chosenLabel={t("your_answer")}
          onConfirm={(id) => p.onAnswer({ choice: Number(id) })}
        />
      )}
      {open && q.allow_text && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) p.onAnswer({ text: text.trim() });
          }}
        >
          <Input
            className="min-w-0 flex-1 px-2.5 py-[7px]"
            placeholder={t("other_answer")}
            aria-label={t("other_answer")}
            maxLength={MAX_ANSWER}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={!text.trim()} className="disabled:cursor-default disabled:opacity-45">
            {t("send_answer")}
          </Button>
        </form>
      )}
      {q.text !== undefined && (
        <div className="answer flex items-start gap-2.5 rounded-lg bg-primary/10 px-3 py-2">
          <Icon icon="mdi:check" size={18} className="mt-px flex-none text-primary" />
          <span className="sr-only">{t("your_answer")}</span>
          <span className="min-w-0 text-[14px] leading-5 wrap-anywhere">{q.text}</span>
        </div>
      )}
      {!open && q.choice === undefined && q.text === undefined && (
        <div className="answer text-muted-foreground">{t("no_answer")}</div>
      )}
    </div>
  );
}
