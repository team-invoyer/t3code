import { invoyerLink } from "@t3tools/shared/url";
import { useGT } from "gt-react";
import { ExternalLinkIcon, PanelRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { HarnessTitleBar } from "../shell/HarnessTitleBar";
import { StatusDot, type TicketAlert } from "../ticket/StatusDot";
import type { DeliveryStage, HarnessSessionInfo, SessionPanel } from "./sessionData";

export type SessionTab = "chat" | "interview" | "testing";

const PILL = "rounded-md bg-primary px-1.5 font-medium text-card";

const toggleClass = (pressed: boolean) =>
  cn(
    "flex h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium @max-xl:px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default",
    pressed
      ? "border-transparent bg-accent-subtle text-accent-text"
      : "border-input text-label-primary",
  );

/** The first and last stage are always named, and the current one between them. */
function DeliveryStrip({ stage }: { readonly stage: DeliveryStage | null }) {
  const gt = useGT();
  const middle = stage === "coding" ? gt`Coding` : stage === "testing" ? gt`Testing` : null;
  const item = (current: boolean, label: string, rest: string) => (
    <span className={current ? PILL : rest} data-current={current ? "" : undefined}>
      {label}
    </span>
  );
  const dot = <span className="text-label-tertiary">·</span>;
  return (
    <div
      className="flex shrink-0 items-center gap-1.5 text-2xs @max-2xl:hidden"
      data-harness-delivery-strip=""
    >
      {item(stage === "scoping", gt`Scoping`, "text-label-secondary")}
      {dot}
      {middle === null ? null : (
        <>
          {item(true, middle, PILL)}
          {dot}
        </>
      )}
      {item(stage === "verified", gt`Verified live`, "text-label-tertiary")}
    </div>
  );
}

export function SessionHeader({
  session,
  stage,
  stageShown,
  tab,
  onTabChange,
  railShown,
  alert,
  onToggleRail,
  panel,
  archive,
  invoyerUrl: ticketUrl,
}: {
  readonly session: HarnessSessionInfo;
  /** Null while the ticket loads or when it is blocked. */
  readonly stage: DeliveryStage | null;
  /** Not while the chat itself says it: in the bar of its gates, or in its next step. */
  readonly stageShown: boolean;
  readonly tab: SessionTab;
  readonly onTabChange: (tab: SessionTab) => void;
  readonly railShown: boolean;
  /** What the rail's Status tab tells; the button tells it while the rail is not shown. */
  readonly alert: TicketAlert | null;
  readonly onToggleRail: () => void;
  readonly panel: SessionPanel;
  /** The button that archives the chat. */
  readonly archive?: ReactNode;
  /** The ticket's page in Invoyer, where that is known. */
  readonly invoyerUrl?: string | undefined;
}) {
  const gt = useGT();
  const invoyerUrl = invoyerLink(ticketUrl);
  const tabs: ReadonlyArray<{ readonly id: SessionTab; readonly label: string }> = [
    { id: "chat", label: gt`Chat` },
    { id: "interview", label: gt`Interview` },
    { id: "testing", label: gt`Testing` },
  ];
  const told = railShown ? null : alert;
  // The panel is part of the chat, so no other tab shows it.
  const panelShown = panel.open && tab === "chat";
  return (
    <HarnessTitleBar className="@container gap-3" data-harness-session-header="">
      <div className="flex min-w-0 items-baseline gap-2 overflow-hidden">
        <h1 className="shrink-0 text-harness-title font-semibold text-label-primary">
          {session.ticketCode}
        </h1>
        <p className="truncate text-label-secondary">{session.ticketTitle}</p>
      </div>
      {/* Gives way before the title does. */}
      <div
        className={cn(
          "flex min-w-0 shrink-99 grow items-center gap-2 overflow-hidden",
          // The card beside the chat has both, with what can be done about them.
          tab === "chat" && "group-has-[[data-thread-details-panel=inline]]/session:*:hidden",
        )}
        data-harness-git-strip=""
      >
        {session.branch === null ? null : (
          <p className="truncate font-mono text-2xs leading-3.5 text-label-secondary">
            {session.branch}
          </p>
        )}
        {session.pullRequest && tab !== "testing" ? (
          <span className="truncate rounded-md bg-secondary px-1.5 text-2xs font-medium text-label-secondary">
            {session.pullRequest.state === null
              ? gt`PR #${{ number: session.pullRequest.number }}`
              : gt`PR #${{ number: session.pullRequest.number }} · ${{ state: session.pullRequest.state }}`}
          </span>
        ) : null}
      </div>
      {stageShown ? <DeliveryStrip stage={stage} /> : null}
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
                "cursor-pointer rounded-full px-2.5 py-0.75 text-xs @max-xl:px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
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
        aria-label={
          told === "blocked"
            ? gt`Ticket · blocked`
            : told === "waiting"
              ? gt`Ticket · parked questions wait`
              : undefined
        }
        aria-pressed={railShown}
        // The rail never shows on Testing: the live view takes the room.
        disabled={tab === "testing"}
        className={toggleClass(railShown)}
        onClick={onToggleRail}
      >
        {gt`Ticket`}
        {told === null ? null : <StatusDot alert={told} />}
      </button>
      {invoyerUrl === undefined ? null : (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          label={gt`Open in Invoyer`}
          side="bottom"
        >
          <a
            href={invoyerUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={gt`Open in Invoyer`}
            className={toggleClass(false)}
          >
            <ExternalLinkIcon aria-hidden className="size-3.5" />
          </a>
        </SharedTooltipTrigger>
      )}
      {archive}
      <SharedTooltipTrigger
        render={<span className="flex shrink-0" />}
        label={
          panel.shortcutLabel === null
            ? gt`Toggle right panel`
            : gt`Toggle right panel (${{ shortcut: panel.shortcutLabel }})`
        }
        side="bottom"
      >
        <button
          type="button"
          aria-label={gt`Toggle right panel`}
          aria-pressed={panelShown}
          disabled={tab !== "chat"}
          className={toggleClass(panelShown)}
          // T3 hands the focus back to it when the panel closes.
          data-right-panel-toggle=""
          onClick={panel.onToggle}
        >
          <PanelRightIcon className="size-3.5" />
        </button>
      </SharedTooltipTrigger>
    </HarnessTitleBar>
  );
}
