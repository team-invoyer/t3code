import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import type { DeliveryStage, HarnessSessionInfo } from "./sessionData";

export type SessionTab = "chat" | "interview" | "smoke";

const PILL = "rounded-md bg-primary px-1.5 font-medium text-card";

/** Harness-faithful: only the first, current and last stage are named. */
function DeliveryStrip({ stage }: { readonly stage: DeliveryStage }) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center gap-1.5 text-2xs" data-harness-delivery-strip="">
      <span className={stage === "scoping" ? PILL : "text-label-secondary"}>{gt`Scoping`}</span>
      <span className="text-label-secondary">·</span>
      {stage === "testing" ? <span className={PILL}>{gt`Testing`}</span> : null}
      <span className="text-label-tertiary">·</span>
      <span className="text-label-tertiary">·</span>
      <span className={stage === "verified" ? PILL : "text-label-tertiary"}>
        {gt`Verified live`}
      </span>
    </div>
  );
}

export function SessionHeader({
  session,
  tab,
  onTabChange,
  railOpen,
  onToggleRail,
}: {
  readonly session: HarnessSessionInfo;
  readonly tab: SessionTab;
  readonly onTabChange: (tab: SessionTab) => void;
  readonly railOpen: boolean;
  readonly onToggleRail: () => void;
}) {
  const gt = useGT();
  const tabs: ReadonlyArray<{ readonly id: SessionTab; readonly label: string }> = [
    { id: "chat", label: gt`Chat` },
    { id: "interview", label: gt`Interview` },
    { id: "smoke", label: gt`Testing` },
  ];
  // The rail never shows on smoke: the live view takes the room.
  const railToggleDisabled = tab === "smoke";
  const railShown = railOpen && !railToggleDisabled;
  return (
    <header
      className="flex h-11 shrink-0 items-center gap-3 rounded-harness-panel border border-card bg-muted ps-4 pe-2.25 text-xs antialiased"
      data-harness-session-header=""
    >
      <div className="flex shrink-0 items-baseline gap-2">
        <h1 className="text-harness-title font-semibold text-label-primary">
          {session.ticketCode}
        </h1>
        <p className="text-label-secondary">{session.ticketTitle}</p>
      </div>
      <div className="flex min-w-0 grow items-center gap-2" data-harness-git-strip="">
        <p className="truncate font-mono text-2xs leading-3.5 text-label-secondary">
          {session.branch}
        </p>
        <p className="shrink-0 text-2xs leading-3.5 text-label-tertiary">{session.treeState}</p>
        {session.pullRequest && tab !== "smoke" ? (
          <span className="shrink-0 rounded-md bg-secondary px-1.5 text-2xs font-medium text-label-secondary">
            {session.pullRequest}
          </span>
        ) : null}
      </div>
      <DeliveryStrip stage={session.stage} />
      <div
        role="tablist"
        aria-label={gt`Session view`}
        className="flex shrink-0 rounded-full bg-secondary p-0.5"
      >
        {tabs.map((item) => {
          const selected = item.id === tab;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={cn(
                "cursor-pointer rounded-full px-2.5 py-0.75 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                selected
                  ? "bg-card font-medium text-label-primary shadow-xs"
                  : "text-label-secondary",
              )}
              onClick={() => onTabChange(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-pressed={railShown}
        disabled={railToggleDisabled}
        className={cn(
          "flex h-6.5 shrink-0 cursor-pointer items-center rounded-full px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default",
          railShown
            ? "bg-accent-subtle text-accent-text"
            : "border border-input text-label-primary",
        )}
        onClick={onToggleRail}
      >
        {gt`Ticket`}
      </button>
    </header>
  );
}
