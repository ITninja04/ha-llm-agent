// The rows of a model list, shared by the picker in the composer and the retry menu.
import { Icon } from "../components/ui/icon";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import type { ModelSuggestion } from "../types";
import { MODEL_ROWS, modelPrice } from "./format";

const ROW = "flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2";
const PLAIN = cn(ROW, "cursor-default flex-wrap justify-between text-[11.5px] text-muted-foreground");

export function ModelRows(p: {
  models: readonly ModelSuggestion[];
  /** Starts each row's id, which is how the search box names the highlighted one. */
  id: string;
  index: number;
  current: string;
  searching: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <>
      <li className={PLAIN} role="presentation">
        <span>{t(p.searching ? "models_found" : "models_suggested_first", { count: p.models.length })}</span>
        <span>{t("model_price_head")}</span>
      </li>
      {p.models.slice(0, MODEL_ROWS).map((m, i) => (
        <li
          key={m.id}
          id={`${p.id}-${i}`}
          role="option"
          aria-selected={i === p.index}
          className={cn(ROW, "cursor-pointer", i === p.index && "active bg-primary-soft", m.id === p.current && "current")}
          // mousedown, not click: the box keeps focus, so the list stays put
          onMouseDown={(e) => {
            e.preventDefault();
            p.onPick(m.id);
          }}
        >
          {m.suggested && <Icon icon="mdi:star-outline" className="flex-none text-primary" />}
          <span
            className={cn(
              "label min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap",
              m.id === p.current && "font-semibold",
            )}
          >
            {m.label}
            {m.label !== m.id && <span className="ml-2 font-mono text-[11.5px] text-muted-foreground">{m.id}</span>}
          </span>
          <span className="flex-none font-mono text-[11.5px] text-muted-foreground">{modelPrice(m)}</span>
        </li>
      ))}
      {p.models.length > MODEL_ROWS && (
        <li className={PLAIN} role="presentation">
          {t("models_more", { count: p.models.length - MODEL_ROWS })}
        </li>
      )}
      {!p.models.length && (
        <li className={PLAIN} role="presentation">
          {t("models_none")}
        </li>
      )}
    </>
  );
}
