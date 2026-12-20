import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { HarnessPillButton } from "./HarnessPillButton";
import type { HarnessSessionInfo } from "./sessionData";

const LADDER_STEPS = 11;

function SectionTitle({ children }: { readonly children: React.ReactNode }) {
  return <p className="text-2xs leading-3.5 font-semibold text-label-secondary">{children}</p>;
}

/**
 * Thin ticket rail for the session view (U11a builds the full rail; swap it in when merged).
 * Read-only apart from the post box, which posts only on the owner's click.
 */
export function SessionRail({
  session,
  onPost,
}: {
  readonly session: HarnessSessionInfo;
  readonly onPost?: ((body: string) => void) | undefined;
}) {
  const gt = useGT();
  const [tab, setTab] = useState<"ticket" | "status">("ticket");
  const [showAll, setShowAll] = useState(false);
  const [draft, setDraft] = useState("");
  const { status } = session;
  return (
    <aside
      aria-label={gt`Ticket rail`}
      data-harness-session-rail=""
      className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-s border-border p-4 text-label-primary"
    >
      <div className="flex flex-col gap-1 border-b border-border pb-3">
        <p className="font-mono text-2xs leading-3.5 font-medium text-accent-text">
          {session.ticketCode}
        </p>
        <p className="text-sm leading-4.5 font-semibold">{session.ticketTitle}</p>
        <span className="self-start rounded-md bg-secondary px-1.5 text-2xs font-medium text-label-secondary">
          {session.stageLabel}
        </span>
        <div className="flex gap-0.5 pt-1" aria-hidden="true">
          {Array.from({ length: LADDER_STEPS }, (_, index) => (
            <span
              key={index}
              className={cn(
                "h-1 grow rounded-xs",
                index + 1 < session.internalStage - 1
                  ? "bg-success"
                  : index + 1 === session.internalStage - 1
                    ? "bg-warning"
                    : "bg-secondary",
              )}
            />
          ))}
        </div>
      </div>
      <div
        role="tablist"
        aria-label={gt`Ticket rail`}
        className="flex shrink-0 gap-0.5 rounded-lg bg-secondary p-0.5"
      >
        {(
          [
            { id: "ticket", label: gt`Ticket` },
            { id: "status", label: gt`Status` },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={cn(
              "flex h-6 grow cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              tab === item.id
                ? "bg-card font-semibold text-label-primary shadow-xs"
                : "font-medium text-label-secondary",
            )}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.id === "ticket" ? (
              <span className="flex h-4 items-center rounded-lg bg-accent-subtle px-1.25 font-mono text-3xs font-medium text-accent-text">
                {session.comments.length}
              </span>
            ) : (
              <span className="size-1.5 shrink-0 rounded-full bg-warning" />
            )}
          </button>
        ))}
      </div>
      {tab === "ticket" ? (
        <div className="flex flex-col gap-3" role="tabpanel">
          <div className="flex flex-col gap-1 border-b border-border pb-3">
            <SectionTitle>{gt`Description`}</SectionTitle>
            <div
              className={cn(
                "relative flex flex-col gap-1 text-xs",
                !showAll && "h-24 overflow-clip",
              )}
            >
              <p>{session.description.summary}</p>
              {session.description.bullets.map((bullet) => (
                <p key={bullet} className="flex gap-1.5">
                  <span className="w-2.5 shrink-0 text-label-tertiary">•</span>
                  {bullet}
                </p>
              ))}
              {showAll ? null : (
                <span className="absolute inset-x-0 bottom-0 h-7 bg-linear-to-b from-transparent to-card" />
              )}
            </div>
            <button
              type="button"
              className="cursor-pointer self-start text-xs font-medium text-accent-text"
              onClick={() => setShowAll((open) => !open)}
            >
              {showAll ? gt`Show less` : gt`Show all`}
            </button>
          </div>
          <div className="flex flex-col gap-2.5">
            <div className="flex items-baseline">
              <p className="grow text-2xs leading-3.5 font-semibold text-label-secondary">
                <T>
                  Comments · <Var>{session.comments.length}</Var>
                </T>
              </p>
              <p className="text-2xs leading-3.5 text-label-tertiary">{gt`oldest first`}</p>
            </div>
            {session.comments.map((comment) => (
              <div
                key={comment.id}
                className={cn(
                  "flex flex-col gap-0.5 text-xs",
                  comment.internal && "border-s-2 border-warning/45 ps-2.5",
                )}
              >
                <div className="flex items-center gap-1.5">
                  <p className="font-semibold">{comment.author}</p>
                  {comment.mine ? <p className="text-2xs text-label-tertiary">{gt`you`}</p> : null}
                  {comment.fromClient ? (
                    <span className="flex h-4 items-center rounded-md bg-info-subtle px-1.5 text-3xs font-medium text-info">
                      {gt`Client`}
                    </span>
                  ) : null}
                  {comment.internal ? (
                    <span className="flex h-4 items-center rounded-md bg-warning-subtle px-1.5 text-3xs font-medium text-warning">
                      {gt`Internal`}
                    </span>
                  ) : null}
                  <p className="grow text-right font-mono text-2xs text-label-tertiary">
                    {comment.when}
                  </p>
                </div>
                <p className={comment.internal ? "text-label-secondary" : undefined}>
                  {comment.body}
                </p>
              </div>
            ))}
            <div className="flex flex-col gap-1.5">
              <textarea
                aria-label={gt`Comment to the client`}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="min-h-14 resize-none rounded-md border border-input bg-muted px-2 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
              <div className="flex items-center gap-2">
                <p className="flex grow items-center gap-1.25 text-2xs leading-3.5 font-medium text-warning">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 12 12"
                    className="size-3 shrink-0"
                    fill="none"
                  >
                    <path
                      d="M6 1.5L11 10.5H1L6 1.5Z"
                      stroke="var(--color-warning)"
                      strokeWidth="1.2"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M6 5V7.2"
                      stroke="var(--color-warning)"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                    <circle cx="6" cy="8.9" r="0.7" fill="var(--color-warning)" />
                  </svg>
                  {gt`Visible to client`}
                </p>
                <HarnessPillButton
                  tone="primary"
                  disabled={onPost === undefined || !draft.trim()}
                  onClick={() => {
                    onPost?.(draft.trim());
                    setDraft("");
                  }}
                >
                  {gt`Post`}
                </HarnessPillButton>
              </div>
              <p className="text-2xs leading-3.5 text-label-tertiary">
                <T>
                  Posts to Invoyer only on your click. Agents never post here: their drafts wait in
                  Client drafts.
                </T>
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-xs" role="tabpanel">
          <div className="flex flex-col gap-1 border-b border-border pb-3">
            <SectionTitle>{gt`Flowchart`}</SectionTitle>
            <ol className="flex flex-col items-center gap-1 rounded-lg bg-muted p-2">
              {status.flowchart.map((node, index) => (
                <li key={node.label} className="flex flex-col items-center gap-1">
                  {index > 0 ? (
                    <span className="text-3xs leading-2.5 text-label-tertiary">↓</span>
                  ) : null}
                  <span
                    className={cn(
                      "rounded-sm px-2 py-0.5 text-2xs leading-3.5",
                      node.state === "done" && "bg-success text-card",
                      node.state === "active" && "bg-warning text-card",
                      node.state === "todo" && "border border-border bg-card text-label-secondary",
                    )}
                  >
                    {node.label}
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div className="flex flex-col gap-1 border-b border-border pb-3">
            <SectionTitle>{gt`Parked questions`}</SectionTitle>
            {status.parked.map((line) => (
              <p key={line} className="text-label-secondary">
                {line}
              </p>
            ))}
          </div>
          <div className="flex flex-col gap-1 border-b border-border pb-3">
            <SectionTitle>{gt`Deviation log`}</SectionTitle>
            {status.deviations.map((line) => (
              <p key={line} className="text-label-secondary">
                {line}
              </p>
            ))}
          </div>
          <div className="flex flex-col gap-1 border-b border-border pb-3">
            <SectionTitle>{gt`Next action`}</SectionTitle>
            <p>{status.nextAction}</p>
          </div>
          <p className="text-2xs leading-3.5 text-label-tertiary">
            <T>
              Handoff updated <Var>{status.handoffUpdated}</Var>
            </T>
          </p>
        </div>
      )}
    </aside>
  );
}
