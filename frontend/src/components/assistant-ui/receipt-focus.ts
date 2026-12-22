// From assistant-ui (packages/ui, elements/receipt-focus.ts, MIT). Answering a card takes
// the button that had the focus off the page, and the browser then drops the focus to the
// top of Home Assistant. This hands it to the card instead.
import { type ComponentProps, useLayoutEffect, useRef } from "react";

type FocusHandlers = Pick<ComponentProps<"div">, "onFocusCapture" | "onBlurCapture">;

export function useReceiptFocus<T extends HTMLElement = HTMLElement>() {
  const focused = useRef<HTMLElement | null>(null);
  const receiptRef = useRef<T | null>(null);

  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || last.isConnected) return;
    focused.current = null;
    // Something else may have taken the focus on purpose. Inside a shadow root the page's
    // own activeElement is the panel, and it is the body once nothing in there has it.
    if (last.ownerDocument.activeElement === last.ownerDocument.body)
      receiptRef.current?.focus({ preventScroll: true });
  });

  const focusHandlers: FocusHandlers = {
    onFocusCapture: (event) => {
      focused.current = event.target as HTMLElement;
    },
    onBlurCapture: (event) => {
      if (event.target.isConnected && !event.currentTarget.contains(event.relatedTarget as Node | null))
        focused.current = null;
    },
  };
  return { receiptRef, focusHandlers };
}
