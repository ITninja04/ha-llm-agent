// Small pieces shared by the chat's rows and the composer.
import type { ComponentProps, ReactNode } from "react";
import { Icon } from "../components/ui/icon";
import { IconButton } from "../components/ui/icon-button";
import { t } from "../i18n";
import { cn } from "../lib/utils";
import type { AttachedFile } from "../types";
import { FILE_ICONS, fileLabel, fmtBytes } from "./files";

/** The assistant's mark: beside a reply, and by the panel's name in the chat list. */
export function Mark({ className, icon = 17, ...props }: ComponentProps<"span"> & { icon?: number }) {
  return (
    <span
      className={cn(
        "flex size-7 items-center justify-center rounded-[9px] bg-[linear-gradient(135deg,var(--primary),color-mix(in_srgb,var(--primary)_55%,#a855f7))] text-white shadow-sm",
        className,
      )}
      {...props}
    >
      <Icon icon="mdi:robot-happy-outline" size={icon} />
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
      <Icon icon={FILE_ICONS[file.kind]} size={18} />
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
      size={14}
      title={t(name ? "remove_file" : "remove_photo")}
      label={name ? `${t("remove_file")}: ${name}` : t("remove_photo")}
      className={cn("p-0.5", className)}
    />
  );
}
