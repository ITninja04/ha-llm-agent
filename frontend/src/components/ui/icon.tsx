import type { ComponentProps, CSSProperties } from "react";

// Home Assistant's icon element. lucide-react is what shadcn uses, but these icons are
// already on the page, follow the icon set the person chose, and cost the bundle nothing.
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "ha-icon": ComponentProps<"span"> & { icon: string };
      "ha-menu-button": ComponentProps<"span">;
    }
  }
}

export function Icon({
  size = 20,
  style,
  ...props
}: Omit<ComponentProps<"span">, "ref"> & { icon: string; size?: number | undefined }) {
  return <ha-icon style={{ "--mdc-icon-size": `${size}px`, ...style } as CSSProperties} {...props} />;
}
