import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

/** shadcn's button, with the panel's sizes. Exported as classes too, because the chat's
 * buttons are assistant-ui primitives that render their own <button>. */
export const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center border border-transparent font-medium transition-[background-color,border-color,filter] duration-[120ms] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:brightness-[1.08]",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent",
        outline: "border-border bg-transparent text-foreground hover:bg-accent",
        ghost: "bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
        destructive: "bg-destructive text-white hover:brightness-[1.08]",
      },
      size: {
        default: "rounded-[10px] px-3.5 py-[7px] text-[14px]",
        sm: "rounded-lg px-2.5 py-[3px] text-[12px]",
        icon: "rounded-[10px] p-[7px] text-[14px] leading-[0]",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export function Button({
  className,
  variant,
  size,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return <button type="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
