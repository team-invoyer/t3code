import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

const TONES = {
  primary: "bg-primary text-card",
  success: "bg-success text-card",
  destructive: "bg-destructive text-card",
  outline: "border border-input bg-card text-label-primary",
  /** An answer that can wait, beside a screen's one filled button. */
  quiet: "bg-accent-subtle font-semibold text-accent-text",
  ghost: "text-label-secondary hover:text-label-primary",
} as const;

/** Paper's 24px pill button (radius 12, 12px medium text). */
export function HarnessPillButton({
  tone = "outline",
  className,
  ...props
}: ComponentProps<"button"> & { readonly tone?: keyof typeof TONES }) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-6 shrink-0 cursor-pointer items-center rounded-full px-2.5 text-xs font-medium whitespace-pre outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-55",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
