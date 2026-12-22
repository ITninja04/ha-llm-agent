import type { ComponentProps } from "react";
import { Button } from "./button";
import { Icon } from "./icon";

/** A button that is only an icon. `label` is its name for screen readers; the tooltip is
 * the same words unless `title` says more. */
export function IconButton({
  icon,
  label,
  title = label,
  size,
  ...props
}: Omit<ComponentProps<typeof Button>, "size"> & { icon: string; label: string; size?: number | undefined }) {
  return (
    <Button variant="ghost" size="icon" title={title} aria-label={label} {...props}>
      <Icon icon={icon} size={size} />
    </Button>
  );
}
