import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

const field =
  "rounded-lg border border-border bg-card px-2 py-[5px] text-[13px] text-inherit outline-none transition-[border-color,box-shadow] duration-[120ms] focus:border-[color-mix(in_srgb,var(--primary)_60%,var(--border))] focus:ring-3 focus:ring-ring";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(field, className)} {...props} />;
}

/** The browser's own select, not a drawn one: on a phone it opens the system picker. */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(field, "disabled:opacity-70", className)} {...props} />;
}

export function Checkbox({ className, ...props }: Omit<ComponentProps<"input">, "type">) {
  return <input type="checkbox" className={cn("m-0 size-4 accent-primary", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn("rounded-lg border border-border bg-card px-2 py-1.5 text-[13px] text-inherit outline-none", className)}
      {...props}
    />
  );
}
