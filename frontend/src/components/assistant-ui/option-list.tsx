// assistant-ui's option list (packages/ui, elements/option-list.tsx, MIT), adapted. Theirs
// keeps the answer in its own state and asks for several at once. Here the server allows
// one, and the chat holds it, so an answer the server refused opens the list again.
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";
import { Icon } from "../ui/icon";

export interface OptionListOption {
  id: string;
  label: string;
  description?: string | undefined;
}

export interface OptionListProps extends Omit<ComponentProps<"div">, "children" | "onSelect"> {
  options: readonly OptionListOption[];
  onConfirm: (id: string) => void;
  /** The answer. Once set, the list is a receipt of it and takes no further input. */
  choice?: string | undefined;
  /** What a screen reader hears before the chosen option. */
  chosenLabel: string;
}

const row = "flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-start";

function OptionText({ option }: { option: OptionListOption }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="text-[14px] leading-5 wrap-anywhere">{option.label}</span>
      {option.description && (
        <span className="text-[12px] leading-4 wrap-anywhere text-muted-foreground">{option.description}</span>
      )}
    </span>
  );
}

export function OptionList({ options, onConfirm, choice, chosenLabel, className, ...props }: OptionListProps) {
  const chosen = options.find((option) => option.id === choice);
  return (
    <div
      role="group"
      data-slot="option-list"
      data-state={chosen ? "receipt" : "open"}
      className={cn("flex flex-col gap-1.5", className)}
      {...props}
    >
      {chosen ? (
        <div className={cn(row, "bg-primary/10")}>
          <Icon icon="mdi:check" size={18} className="mt-px flex-none text-primary" />
          <span className="sr-only">{chosenLabel}</span>
          <OptionText option={chosen} />
        </div>
      ) : (
        options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={cn(
              row,
              "cursor-pointer border border-border bg-transparent transition-colors duration-[120ms] hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary",
            )}
            onClick={() => onConfirm(option.id)}
          >
            <OptionText option={option} />
          </button>
        ))
      )}
    </div>
  );
}
