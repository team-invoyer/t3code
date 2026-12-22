import type { ComponentProps } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";

/** The gray bar at the top of a Harness page; in the desktop app it moves the window. */
export function HarnessTitleBar({ className, children, ...props }: ComponentProps<"header">) {
  return (
    <header
      className={cn(
        "relative flex h-11 shrink-0 items-center rounded-harness-panel border border-card bg-muted ps-4 pe-2.25 text-xs antialiased",
        isElectron && "drag-region",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        className,
      )}
      {...props}
    >
      {/* The page's 10px padding around the bar, up to the window's edge. */}
      {isElectron ? (
        <div aria-hidden="true" className="drag-region absolute -inset-x-2.75 bottom-full h-2.75" />
      ) : null}
      {children}
    </header>
  );
}
