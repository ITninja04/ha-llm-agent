import { Popover as Base } from "@base-ui/react/popover";
import { createContext, useContext, useRef, type ComponentProps, type RefObject } from "react";
import { cn } from "../../lib/utils";

/** Where popups are put. It has to be an element inside the panel's shadow root: the
 * default, document.body, is outside it, where none of the panel's styles reach. */
export const PortalContainer = createContext<RefObject<HTMLElement | null>>({ current: null });

export const Popover = Base.Root;
export const PopoverTrigger = Base.Trigger;

export function PopoverContent({
  className,
  children,
  anchor,
  sideOffset,
  alignOffset,
  ...props
}: ComponentProps<typeof Base.Popup> &
  Pick<ComponentProps<typeof Base.Positioner>, "anchor" | "sideOffset" | "alignOffset">) {
  const container = useContext(PortalContainer);
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Base.Portal container={container}>
      <Base.Positioner
        anchor={anchor}
        side="bottom"
        align="end"
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        // stay under the header even in a short floating window; it scrolls with nothing
        collisionAvoidance={{ side: "none", align: "none" }}
      >
        <Base.Popup
          ref={popup}
          // Opened from the keyboard, focus goes to the first field. Opened with a pointer
          // it goes to the popup itself, so no field lights up that nobody chose.
          initialFocus={(how) => (how === "keyboard" ? true : popup.current)}
          className={cn(
            "rounded-[14px] border border-border bg-popover text-popover-foreground shadow-lg outline-none",
            className,
          )}
          {...props}
        >
          {children}
        </Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  );
}
