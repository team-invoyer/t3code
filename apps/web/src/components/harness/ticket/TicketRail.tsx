import { useAtom } from "@effect/atom-react";
import type { TicketComment, TicketDetail } from "@t3tools/contracts/tickets";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { cn } from "~/lib/utils";

import { commentText, handoffField, htmlToBlocks } from "./ticketDetail.logic";

// shortcut: Invoyer's task page URL is not in TicketDetail; links to the app root until it is.
const INVOYER_URL = "https://invoyer.cloud/";

export type PostOutcome =
  | { readonly kind: "confirmed" }
  | { readonly kind: "not-confirmed"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

export interface TicketRailProps {
  readonly ticket: TicketDetail;
  /** Null while the thread is still loading. */
  readonly comments: ReadonlyArray<TicketComment> | null;
  readonly commentsError: string | null;
  /** Posts client-visible; called only from the Post button. */
  readonly onPost: (text: string) => Promise<PostOutcome>;
  /** Parked questions wait for the owner: the Status tab shows an amber dot. */
  readonly waiting: boolean;
  /** Shown in Status only when known. */
  readonly accounts?: { readonly coordinator: string; readonly units: string } | undefined;
}

/** Keyed by the ticket, so its open tab and description never carry over to the next one. */
export function TicketRail(props: TicketRailProps) {
  return <Rail key={props.ticket.code} {...props} />;
}

function Rail(props: TicketRailProps) {
  const gt = useGT();
  const [tab, setTab] = useState<"ticket" | "status">("ticket");
  const blocked = props.ticket.stage === 13;
  const waiting = props.waiting;
  const tabClass = (active: boolean) =>
    cn(
      "flex h-6 grow cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs",
      active
        ? "bg-card font-semibold text-label-primary shadow-xs"
        : "font-medium text-label-secondary",
    );
  return (
    <aside className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l border-border p-4 text-xs">
      <div className="flex shrink-0 gap-0.5 rounded-lg bg-secondary p-0.5" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "ticket"}
          className={tabClass(tab === "ticket")}
          onClick={() => setTab("ticket")}
        >
          {gt({ context: "rail tab" })`Ticket`}
          {props.comments !== null && props.comments.length > 0 ? (
            <span className="flex h-4 items-center rounded-lg bg-accent-subtle px-1.25 font-mono text-3xs font-medium text-accent-text">
              {props.comments.length}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "status"}
          className={tabClass(tab === "status")}
          onClick={() => setTab("status")}
        >
          {gt({ context: "rail tab" })`Status`}
          {blocked || waiting ? (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                blocked ? "bg-destructive" : "bg-warning",
              )}
              data-status-dot={blocked ? "blocked" : "waiting"}
            />
          ) : null}
        </button>
      </div>
      {tab === "ticket" ? (
        <div className="flex flex-col gap-3" role="tabpanel">
          <Description ticket={props.ticket} />
          <Comments {...props} />
        </div>
      ) : (
        <Status ticket={props.ticket} accounts={props.accounts} />
      )}
    </aside>
  );
}

function Description(props: { readonly ticket: TicketDetail }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const blocks = htmlToBlocks(props.ticket.scope);
  const long = blocks.length > 3 || blocks.reduce((sum, block) => sum + block.text.length, 0) > 240;
  return (
    <section className="flex flex-col gap-1.5 border-b border-border pb-3">
      <div className="flex items-baseline">
        <T>
          <h3 className="grow text-2xs leading-3.5 font-semibold text-label-secondary">
            Description
          </h3>
        </T>
        <a
          href={INVOYER_URL}
          target="_blank"
          rel="noreferrer"
          className="text-xs text-accent-text underline decoration-1"
        >
          {gt`Open in Invoyer ↗`}
        </a>
      </div>
      {blocks.length === 0 ? (
        <T>
          <p className="text-xs text-label-tertiary">No description.</p>
        </T>
      ) : (
        <div
          className={cn(
            "relative flex shrink-0 flex-col gap-1.5",
            !open && long && "h-25.5 overflow-clip",
          )}
          data-description-clamped={!open && long ? "" : undefined}
        >
          {blocks.map((block) =>
            block.kind === "item" ? (
              <div key={`item:${block.text}`} className="flex gap-1.5 leading-4.25">
                <span className="w-2.5 shrink-0 text-label-tertiary">•</span>
                <p className="text-label-primary">{block.text}</p>
              </div>
            ) : (
              <p key={`paragraph:${block.text}`} className="leading-4.25 text-label-primary">
                {block.text}
              </p>
            ),
          )}
          {!open && long ? (
            <div className="absolute inset-x-0 bottom-0 h-7 bg-linear-to-b from-transparent to-card" />
          ) : null}
        </div>
      )}
      {long ? (
        <button
          type="button"
          className="cursor-pointer self-start text-xs font-medium text-accent-text"
          onClick={() => setOpen(!open)}
        >
          {open ? gt`Show less` : gt`Show all`}
        </button>
      ) : null}
    </section>
  );
}

type PostState =
  | { readonly kind: "idle" }
  | { readonly kind: "posting" }
  | { readonly kind: "posted" }
  | { readonly kind: "not-confirmed"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

interface CommentDraft {
  readonly text: string;
  readonly post: PostState;
}

/**
 * A comment goes to the client of one ticket, so what the owner typed and how its post ended
 * belong to that ticket's code, not to the box that happens to be on screen.
 */
const commentDraftAtom = Atom.family((code: string) =>
  Atom.make<CommentDraft>({ text: "", post: { kind: "idle" } }).pipe(
    Atom.keepAlive,
    Atom.withLabel(`harness-comment-draft:${code}`),
  ),
);

function Comments(props: TicketRailProps) {
  const gt = useGT();
  // `setDraft` keeps writing to this ticket's draft, also after the owner opened another one.
  const [{ text: draft, post }, setDraft] = useAtom(commentDraftAtom(props.ticket.code));
  const posting = post.kind === "posting";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- "just now · Posted" is only true while the owner stays; the draft outlives this view
  useEffect(
    () => () =>
      setDraft((current) =>
        current.post.kind === "posted" ? { ...current, post: { kind: "idle" } } : current,
      ),
    [setDraft],
  );
  const send = () => {
    const text = draft.trim();
    if (text === "" || posting) return;
    setDraft({ text: draft, post: { kind: "posting" } });
    void props.onPost(text).then((outcome) => {
      if (outcome.kind === "failed") {
        setDraft({ text: draft, post: { kind: "failed", message: outcome.message } });
        return;
      }
      // Invoyer may have it either way: the draft goes so a second click cannot post it twice.
      setDraft({
        text: "",
        post:
          outcome.kind === "confirmed"
            ? { kind: "posted" }
            : { kind: "not-confirmed", message: outcome.message },
      });
    });
  };
  const comments = props.comments ?? [];
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-baseline">
        <h3 className="grow text-2xs leading-3.5 font-semibold text-label-secondary">
          {gt`Comments · ${{ count: comments.length }}`}
        </h3>
        <T>
          <p className="text-2xs leading-3.5 text-label-tertiary">oldest first</p>
        </T>
      </div>
      {props.commentsError !== null ? (
        <p className="text-destructive" role="alert">
          {props.commentsError}
        </p>
      ) : props.comments === null ? (
        <T>
          <p className="text-label-tertiary">Loading comments…</p>
        </T>
      ) : null}
      <ol className="flex flex-col gap-2.5">
        {comments.map((comment) =>
          comment.unreadable === true ? (
            <li key={comment.id} className="text-label-tertiary" data-comment-id={comment.id}>
              {gt`This comment can't be shown. Open it in Invoyer.`}
            </li>
          ) : (
            <li
              key={comment.id}
              className={cn(
                "flex flex-col gap-1",
                comment.internal && "border-l-2 border-warning/45 pl-2.5",
              )}
              data-comment-id={comment.id}
            >
              <div className="flex items-center gap-1.5">
                <p className="font-semibold text-label-primary">
                  {comment.authorName === "" ? gt`Unknown author` : comment.authorName}
                </p>
                {comment.internal ? (
                  <span className="flex h-4 items-center rounded-lg bg-warning-subtle px-1.5 text-3xs font-medium text-warning">
                    {gt({ context: "comment not visible to the client" })`Internal`}
                  </span>
                ) : null}
                <p className="grow text-right font-mono text-2xs text-label-tertiary">
                  <RelativeTime timestamp={comment.createdAt} />
                </p>
              </div>
              <p
                className={cn(
                  "leading-4.25 whitespace-pre-line",
                  comment.internal ? "text-label-secondary" : "text-label-primary",
                )}
                data-comment-body=""
              >
                {commentText(comment.body)}
              </p>
            </li>
          ),
        )}
      </ol>
      <div className="flex flex-col gap-1.5 pt-0.5">
        <textarea
          className={cn(
            "min-h-14 resize-y rounded-lg border border-border bg-card px-2 py-1.5 leading-4.25 text-label-primary outline-none placeholder:text-label-tertiary focus:border-primary focus:ring-3 focus:ring-accent-subtle focus:ring-inset",
            posting && "bg-muted text-label-secondary",
          )}
          aria-label={gt`Comment to the client`}
          placeholder={gt`Write to the client…`}
          value={draft}
          disabled={posting}
          onChange={(event) => setDraft({ text: event.target.value, post: { kind: "idle" } })}
        />
        <div className="flex items-center gap-2">
          <p className="flex grow items-center gap-1.25 text-2xs leading-3.5 font-medium text-warning">
            <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0" fill="none">
              <path
                d="M6 1.5L11 10.5H1L6 1.5Z"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path d="M6 5V7.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              <circle cx="6" cy="8.9" r="0.7" fill="currentColor" />
            </svg>
            {gt`Visible to client`}
          </p>
          <button
            type="button"
            className="h-6 cursor-pointer rounded-xl bg-primary px-2.5 font-medium text-card disabled:cursor-default disabled:opacity-55"
            disabled={posting || draft.trim() === ""}
            onClick={send}
          >
            {posting ? gt`Posting…` : gt({ context: "verb, posts a comment" })`Post`}
          </button>
        </div>
        <PostStatus post={post} />
        <T>
          <p className="text-2xs leading-3.75 text-label-tertiary">
            Posts to Invoyer only on your click. Agents never post here: their drafts wait in Client
            drafts.
          </p>
        </T>
      </div>
    </section>
  );
}

function PostStatus(props: { readonly post: PostState }) {
  const gt = useGT();
  switch (props.post.kind) {
    case "posted":
      return (
        <p className="font-mono text-2xs text-success" role="status">
          {gt`just now · Posted · Read back ✓`}
        </p>
      );
    case "not-confirmed":
      return (
        <p className="text-2xs text-warning" role="alert">
          {gt`Not confirmed: ${{ reason: props.post.message }} Check Invoyer before posting again.`}
        </p>
      );
    case "failed":
      return (
        <p className="text-2xs text-destructive" role="alert">
          {gt`Not posted: ${{ reason: props.post.message }}`}
        </p>
      );
    default:
      return null;
  }
}

function Status(props: {
  readonly ticket: TicketDetail;
  readonly accounts: TicketRailProps["accounts"];
}) {
  const gt = useGT();
  const { ticket } = props;
  const confirmation = handoffField(ticket.handoff, "Authorization");
  const git = handoffField(ticket.handoff, "Git");
  const synced = ticket.handoff.blocks.length > 0;
  const quoted = ticket.estimatedHours;
  const logged = ticket.loggedHours ?? 0;
  const section = "flex flex-col gap-1.5 border-b border-border pb-3";
  const heading = "text-2xs leading-3.5 font-semibold text-label-secondary";
  return (
    <div className="flex flex-col gap-3" role="tabpanel">
      <section className={section}>
        <T>
          <h3 className={heading}>Coding-start confirmation</h3>
        </T>
        <p className="leading-4.25 text-label-primary">
          {confirmation ?? gt`Not recorded in the handoff.`}
        </p>
      </section>
      <section className={section}>
        <T>
          <h3 className={heading}>Git</h3>
        </T>
        <p className="leading-4.25 break-words text-label-primary">
          {git ?? gt`Not recorded in the handoff.`}
        </p>
      </section>
      <section className={section}>
        <T>
          <h3 className={heading}>Invoyer</h3>
        </T>
        <div className="flex items-center gap-1.5">
          <span
            className={cn("size-1.5 shrink-0 rounded-full", synced ? "bg-success" : "bg-warning")}
          />
          <p className="grow text-label-primary">
            {ticket.stageLabel === null
              ? gt`Stage ${{ stage: ticket.stage }}`
              : gt`Stage ${{ stage: ticket.stage }} · ${{ label: ticket.stageLabel }}`}
          </p>
        </div>
        <p className="leading-4.25 text-label-secondary">
          {synced ? gt`Handoff read from Invoyer.` : gt`No handoff in Invoyer yet.`}
        </p>
        {ticket.blockedReason === null ? null : (
          <p className="leading-4.25 text-destructive">{ticket.blockedReason}</p>
        )}
      </section>
      {props.accounts === undefined ? null : (
        <section className={section}>
          <T>
            <h3 className={heading}>Accounts</h3>
          </T>
          <div className="flex">
            <T>
              <p className="grow text-label-secondary">Coordinator</p>
            </T>
            <p className="text-label-primary">{props.accounts.coordinator}</p>
          </div>
          <div className="flex">
            <T>
              <p className="grow text-label-secondary">Units</p>
            </T>
            <p className="text-label-primary">{props.accounts.units}</p>
          </div>
        </section>
      )}
      <section className="flex flex-col gap-2">
        <T>
          <h3 className={heading}>Hours</h3>
        </T>
        <div className="flex items-baseline gap-2">
          <p className="font-mono text-xl leading-6.5 font-medium text-label-primary">
            {logged.toFixed(1)}
          </p>
          <p className="text-label-secondary">
            {quoted === null
              ? gt`booked · no quote yet`
              : gt`booked of ${{ quoted: quoted.toFixed(1) }} h quoted`}
          </p>
        </div>
        {quoted === null || quoted <= 0 ? null : (
          <div className="flex h-1 shrink-0 rounded-xs bg-secondary">
            <div
              className="h-1 rounded-xs bg-primary"
              style={{ width: `${Math.min(100, (logged / quoted) * 100)}%` }}
            />
          </div>
        )}
      </section>
    </div>
  );
}
