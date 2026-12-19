import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/** The white page body under the top bar. */
export function HarnessContentCard({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-h-0 grow flex-col overflow-y-auto rounded-xl bg-card px-6 py-5 text-label-primary",
        className,
      )}
      data-harness-content=""
      {...props}
    />
  );
}
