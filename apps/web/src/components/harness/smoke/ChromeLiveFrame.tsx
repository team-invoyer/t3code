import { T, useGT, Var } from "gt-react";

import { cn } from "~/lib/utils";

import { LiveChromeMirror, useChromeMirror } from "./LiveChromeMirror";

interface SmokeCapture {
  /** The tab URL in the owner's real Chrome. */
  readonly url: string;
  readonly tab: number;
}

function ChromeMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0" fill="none">
      <circle cx="6" cy="6" r="5.25" stroke="var(--color-label-secondary)" strokeWidth="1.2" />
      <circle cx="6" cy="6" r="2" fill="var(--color-label-secondary)" />
      <path
        d="M6 4H10.8M4.27 7L1.9 2.9M7.73 7L5.33 11.2"
        stroke="var(--color-label-secondary)"
        strokeWidth="1.2"
      />
    </svg>
  );
}

/**
 * The owner's real headed Chrome, as Claude in Chrome drives it, mirrored live from the tab the
 * run uses. There is no headless or built-in browser.
 */
export function ChromeLiveFrame({
  connected,
  account,
  capture,
  pendingUrl,
  stepNumber,
  className,
}: {
  readonly connected: boolean;
  readonly account: string;
  readonly capture: SmokeCapture | null;
  /** The URL the paused step will open, shown while Chrome is away. */
  readonly pendingUrl?: string | undefined;
  readonly stepNumber: number | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const mirror = useChromeMirror(connected && capture ? capture.tab : null);
  return (
    <section
      aria-label={gt`Your Chrome · headed`}
      data-harness-chrome-frame={connected ? "live" : "disconnected"}
      className={cn(
        "flex min-h-0 grow flex-col overflow-clip rounded-harness-card border border-border",
        className,
      )}
    >
      <div className="flex h-7 shrink-0 items-center gap-3 border-b border-border bg-muted px-3 text-2xs">
        <div className="flex shrink-0 items-center gap-1.5">
          <ChromeMark />
          {connected ? (
            <p className="font-semibold text-label-primary">
              <T>
                Your Chrome · headed · <Var>{account}</Var> · live view
              </T>
            </p>
          ) : (
            <p className="font-semibold text-destructive">
              <T>Your Chrome · not connected</T>
            </p>
          )}
        </div>
        <p
          className={cn(
            "min-w-0 grow truncate font-mono",
            connected ? "text-label-primary" : "text-center text-label-tertiary",
          )}
        >
          {mirror.frame?.url ?? capture?.url ?? pendingUrl}
        </p>
        <p className="shrink-0 text-label-tertiary">
          {connected && capture ? (
            <T>
              <span className="text-success">●</span> Claude driving · tab <Var>{capture.tab}</Var>
            </T>
          ) : (
            <T>
              <span className="text-destructive">●</span> no live tab
            </T>
          )}
        </p>
      </div>
      {connected && capture ? (
        <LiveChromeMirror view={mirror} />
      ) : (
        <div className="flex grow flex-col items-center justify-center gap-1 bg-muted px-6 text-center">
          {connected ? (
            <>
              <p className="text-xs font-medium text-label-secondary">
                <T>No live tab yet</T>
              </p>
              <p className="text-2xs text-label-tertiary">
                <T>The tab Claude drives shows here once the step opens it.</T>
              </p>
            </>
          ) : (
            <>
              <p className="text-xs font-medium text-label-secondary">
                {stepNumber === null ? (
                  <T>No live view.</T>
                ) : (
                  <T>
                    No live view. Step <Var>{stepNumber}</Var> has not run.
                  </T>
                )}
              </p>
              <p className="text-2xs text-label-tertiary">
                <T>
                  The live view of your Chrome comes back here once Claude in Chrome reconnects.
                </T>
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
