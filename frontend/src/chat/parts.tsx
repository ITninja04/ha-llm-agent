// Small pieces shared by the chat's rows and the composer.
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import { Icon } from "../components/ui/icon";
import { IconButton } from "../components/ui/icon-button";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import type { AttachedFile } from "../types";
import { usePanel } from "./hooks";
import { FILE_ICONS, fileLabel, fmtBytes } from "./files";

/** The assistant's mark: beside a reply, and by the panel's name in the chat list. */
export function Mark({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "flex size-7 items-center justify-center rounded-[9px] bg-[linear-gradient(135deg,var(--primary),color-mix(in_srgb,var(--primary)_55%,#a855f7))] text-white shadow-sm",
        className,
      )}
      {...props}
    >
      <Icon icon="mdi:robot-happy-outline" />
    </span>
  );
}

/** How long the step being worked on has taken, from three seconds up: most steps are
 * quicker, and a number that flashes by says nothing. Hidden from screen readers, which
 * would read the chat's log out again every second. */
export function Elapsed({ before = "" }: { before?: string }) {
  const store = usePanel();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const count = store.stepAt ? Math.floor((Date.now() - store.stepAt) / 1000) : 0;
  if (count < 3) return null;
  return (
    <span className="elapsed flex-none text-[12.5px] text-muted-foreground tabular-nums" aria-hidden>
      {before}
      {t("seconds", { count })}
    </span>
  );
}

/** A file's kind, name and size, with a remove button while it is a draft. */
export function FileChip({ file, children }: { file: AttachedFile; children?: ReactNode }) {
  return (
    <span
      className="file inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[10px] border border-border bg-card px-2 py-1 text-[13px] whitespace-nowrap text-foreground"
      title={file.name}
    >
      <Icon icon={FILE_ICONS[file.kind]} />
      <span className="max-w-[220px] min-w-0 overflow-hidden text-ellipsis max-[600px]:max-w-[40vw]">{file.name}</span>
      <span className="flex-none text-[12px] text-muted-foreground">
        {fileLabel(file)}, {fmtBytes(file.size)}
      </span>
      {children}
    </span>
  );
}

/** The small x on a file or photo that has not been sent. */
export function removeButton(name: string, className: string) {
  return (
    <IconButton
      icon="mdi:close"
      title={t(name ? "remove_file" : "remove_photo")}
      label={name ? `${t("remove_file")}: ${name}` : t("remove_photo")}
      className={cn("p-0.5", className)}
    />
  );
}
