import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "~/components/ui/button";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

const FOLDED_KEY = "t3code:testing-list-folded";

/** Twice the list's width (w-88): in a narrower tab the list would hide most of the picture. */
const NARROW_REM = 44;

/**
 * The testing runs over the picture, which lies behind them in the whole tab. A text in its place
 * takes the room the list leaves free. The list folds to a bar.
 */
export function FloatingRunList({
  head,
  bar,
  picture,
  children,
}: {
  readonly head: ReactNode;
  /** What the folded list says. */
  readonly bar: string;
  readonly picture: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [folded, setFolded] = useLocalStorage(FOLDED_KEY, false, Schema.Boolean);
  // A narrow tab starts folded and keeps its own choice, so the remembered one survives it.
  const [tab, setTab] = useState({ narrow: false, open: false });
  const toggle = useRef<HTMLButtonElement>(null);
  const open = tab.narrow ? tab.open : !folded;
  const show = (next: boolean) => {
    flushSync(() => (tab.narrow ? setTab({ narrow: true, open: next }) : setFolded(!next)));
    toggle.current?.focus();
  };
  const measureTab = (element: HTMLDivElement | null) => {
    if (element === null) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(element.ownerDocument.documentElement).fontSize);
      const narrow = element.clientWidth < NARROW_REM * rem;
      setTab((current) => (current.narrow === narrow ? current : { narrow, open: false }));
    };
    measure();
    return observeResize(element, measure);
  };
  return (
    <div
      ref={measureTab}
      className={cn(
        "relative isolate flex min-h-0 grow gap-3 p-3",
        (tab.narrow || !open) && "flex-col",
      )}
    >
      <div
        className="z-10 flex max-h-full min-h-0 max-w-full flex-col self-start overflow-hidden rounded-harness-card border border-border bg-popover text-popover-foreground shadow-lg"
        data-harness-testing-list=""
      >
        {open ? (
          <div className="flex min-h-0 w-88 max-w-full flex-col">
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border ps-3 pe-1.5">
              {head}
              <Button
                ref={toggle}
                size="xs"
                variant="ghost-muted"
                aria-expanded
                onClick={() => show(false)}
              >
                {gt({ context: "folds the list of testing steps" })`Hide`}
              </Button>
            </div>
            <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-3 pb-3">{children}</div>
          </div>
        ) : (
          <Button
            ref={toggle}
            size="sm"
            variant="ghost"
            aria-expanded={false}
            onClick={() => show(true)}
          >
            {bar}
          </Button>
        )}
      </div>
      {picture}
    </div>
  );
}
