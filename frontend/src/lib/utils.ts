import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Join class names; a later Tailwind utility replaces an earlier one it conflicts with,
 * so a component's own classes can be overridden by the place that uses it. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function errText(err: unknown): string {
  return (err as { message?: string }).message ?? String(err);
}
