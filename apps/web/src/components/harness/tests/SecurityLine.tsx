import type { TestCard } from "@t3tools/client-runtime/harness/test-card";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";

import { TONE_TEXT } from "./CheckBar";

/** How the security review ended. What is still open lists on a click: how bad, and what. */
export function SecurityLine({
  security: { open, quiet, text, tone },
}: {
  readonly security: NonNullable<TestCard["security"]>;
}) {
  const color = tone === "plain" ? "text-label-secondary" : TONE_TEXT[tone];
  return (
    <div className="flex flex-wrap justify-end gap-x-1.5 text-xs">
      {open.length === 0 ? (
        <p className={color}>{text}</p>
      ) : (
        <Popover>
          <PopoverTrigger
            render={
              <button
                type="button"
                className={cn(
                  "cursor-pointer rounded-sm underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  color,
                )}
              />
            }
          >
            {text}
          </PopoverTrigger>
          <PopoverPopup align="end" padding="compact" width="md" aria-label={text}>
            <ul className="flex flex-col gap-2 text-xs">
              {open.map(({ severity, title }) => (
                <li key={`${severity} ${title}`} className="flex gap-2">
                  {severity === "" ? null : (
                    <span className="shrink-0 font-medium text-destructive">{severity}</span>
                  )}
                  <span className="min-w-0 wrap-anywhere text-label-primary">{title}</span>
                </li>
              ))}
            </ul>
          </PopoverPopup>
        </Popover>
      )}
      {quiet === null ? null : <p className="text-label-tertiary">{quiet}</p>}
    </div>
  );
}
