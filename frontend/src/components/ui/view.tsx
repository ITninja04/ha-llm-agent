// What Changes, Notes and Usage share: a pane that scrolls in the chat's place, made of
// full width bars with a line under each.
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";

export function View({ name, className, ...props }: ComponentProps<"section"> & { name: string }) {
  return (
    <section
      data-view={name}
      className={cn("@container min-h-0 flex-1 overflow-y-auto overscroll-contain", className)}
      {...props}
    />
  );
}

export function Bar({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "bar flex flex-wrap items-center gap-2 border-b border-border px-5 py-2.5 text-[13px] text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function Tab({ selected, ...props }: ComponentProps<typeof Button> & { selected: boolean }) {
  return <Button role="tab" size="sm" variant={selected ? "default" : "secondary"} aria-selected={selected} {...props} />;
}

export function Empty({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("empty p-8 text-center text-muted-foreground", className)} {...props} />;
}
