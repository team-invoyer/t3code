import type {
  HarnessCardAction,
  HarnessOwnerCard,
  HarnessSettingsCard,
} from "@t3tools/contracts/harnessWaiting";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTime } from "~/timestampFormat";

import { ChatStepRows } from "../steps/ChatStepRows";
import type { ChatAtStep, StepsAnswer } from "../steps/nextSteps";
import { WaitingIconGlyph } from "./WaitingIcons";
import {
  WAITING_FILTERS,
  type WaitingFilter,
  type WaitingGroup,
  type WaitingItem,
} from "./waitingModel";

export interface WaitingViewProps {
  /** Whether the server told which chats wait; an empty list is an answer only then. */
  readonly answer: StepsAnswer;
  /** The chats that stand still until the owner acts, longest wait first. */
  readonly chats: ReadonlyArray<ChatAtStep>;
  /** What else waits in a chat than its next step, by chat. */
  readonly notes?: ReadonlyMap<string, string>;
  readonly aside: ReadonlyArray<ChatAtStep>;
  readonly items: ReadonlyArray<WaitingItem>;
  readonly settings: ReadonlyArray<HarnessSettingsCard>;
  readonly now: number;
  /** The owner's click on a card: books, posts or creates (accept), or drops it (dismiss). */
  readonly onCardAction: (card: HarnessOwnerCard, action: HarnessCardAction) => Promise<void>;
  readonly onApproveSettings: (card: HarnessSettingsCard) => Promise<void>;
  /** The owner read a notice: it leaves the list. */
  readonly onDismissNotice: (id: string) => Promise<void>;
}

type Section = "chats" | WaitingGroup;

const SECTION_DOT: Record<Section, string> = {
  chats: "bg-warning",
  bookkeeping: "bg-info",
  setup: "bg-label-tertiary",
};

type OpenDialog =
  | { readonly type: "card"; readonly card: HarnessOwnerCard }
  | { readonly type: "settings"; readonly card: HarnessSettingsCard }
  | null;

export function WaitingView({
  answer,
  chats,
  notes,
  aside,
  items,
  settings,
  now,
  onCardAction,
  onApproveSettings,
  onDismissNotice,
}: WaitingViewProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<WaitingFilter>("all");
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asideShown, setAsideShown] = useState(false);
  const age = (since: string | null) =>
    since === null ? "" : (formatRelativeTime(since, now, m)?.value ?? "");
  const inGroup = (group: WaitingGroup) => items.filter((item) => item.group === group);
  const counts: Record<WaitingFilter, number> = {
    all: chats.length + items.length,
    chats: chats.length,
    bookkeeping: inGroup("bookkeeping").length,
    setup: inGroup("setup").length,
  };
  const oldest = [
    ...chats.map(({ chat }) => chat.since),
    ...items.flatMap((item) => item.since ?? []),
  ]
    .toSorted()
    .at(0);

  const filterLabel: Record<WaitingFilter, string> = {
    all: gt`All ${{ count: counts.all }}`,
    chats: gt`Chats ${{ count: counts.chats }}`,
    bookkeeping: gt`Bookkeeping ${{ count: counts.bookkeeping }}`,
    setup: gt`Setup ${{ count: counts.setup }}`,
  };
  const smaller = items.length;
  const summary = [
    answerNote(answer, chats.length, gt),
    smaller === 0
      ? null
      : chats.length === 0
        ? gt`${plural({ smaller }, { one: part`${{ smaller }} smaller thing can wait`, other: part`${{ smaller }} smaller things can wait` })}`
        : gt`${plural({ smaller }, { one: part`and ${{ smaller }} smaller thing`, other: part`and ${{ smaller }} smaller things` })}`,
    oldest === undefined ? null : gt`oldest ${{ age: age(oldest) }}`,
  ];

  const run = async (key: string, work: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    // `.finally`, not try/finally: React Compiler skips components with a `finally` clause.
    await work()
      .then(() => setDialog(null))
      .finally(() => setBusy(null));
  };

  const act = (item: WaitingItem) => {
    const action = item.action;
    switch (action.type) {
      case "thread":
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(action.thread),
        });
        return;
      case "route":
        void navigate({ to: action.to });
        return;
      case "book":
        void run(action.card.id, () => onCardAction(action.card, "accept"));
        return;
      case "card":
        setDialog({ type: "card", card: action.card });
        return;
      case "settings":
        setDialog({ type: "settings", card: action.card });
        return;
      case "notice":
        void run(item.id, () => onDismissNotice(action.id));
        return;
    }
  };

  const rows = (group: WaitingGroup) =>
    inGroup(group).map((item) => (
      <ItemRow
        key={item.id}
        item={item}
        age={age(item.since)}
        disabled={busy !== null}
        onAct={() => act(item)}
        onDismiss={(id) => void run(item.id, () => onDismissNotice(id))}
      />
    ));
  const show = (section: Section) =>
    counts[section] > 0 && (filter === "all" || filter === section);

  return (
    <>
      <div className="flex h-7.5 shrink-0 items-center gap-2.5">
        <h2 className="shrink-0 text-lg font-semibold text-label-primary">
          <ChatsWaiting count={chats.length} answer={answer} />
        </h2>
        <p className="min-w-0 grow truncate text-xs text-label-secondary">
          {summary.filter(Boolean).join(" · ")}
        </p>
        <ToggleGroup
          aria-label={gt`Filter`}
          value={[filter]}
          onValueChange={(next) => {
            const value = next[0];
            if (value !== undefined && (WAITING_FILTERS as ReadonlyArray<string>).includes(value))
              setFilter(value as WaitingFilter);
          }}
        >
          {WAITING_FILTERS.map((key) => (
            <Toggle key={key} value={key}>
              {filterLabel[key]}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {show("chats") || show("bookkeeping") || show("setup") ? (
        <div
          className="mt-3.5 flex shrink-0 flex-col overflow-clip rounded-harness-card border border-border"
          data-harness-waiting-list=""
        >
          {show("chats") ? (
            <Band
              section="chats"
              title={gt`Your next step`}
              note={gt`these chats stand still until you act`}
              count={counts.chats}
            >
              <ChatStepRows
                chats={chats}
                notes={notes}
                onReviewSettings={(threadId) => {
                  const card = settings.find((entry) => entry.threadIds.includes(threadId));
                  if (card !== undefined) setDialog({ type: "settings", card });
                }}
              />
            </Band>
          ) : null}
          {show("bookkeeping") ? (
            <Band
              section="bookkeeping"
              title={gt`Bookkeeping`}
              note={gt`can wait`}
              count={counts.bookkeeping}
            >
              {rows("bookkeeping")}
            </Band>
          ) : null}
          {show("setup") ? (
            <Band
              section="setup"
              title={gt`Setup needs a hand`}
              note={gt`can wait`}
              count={counts.setup}
            >
              {rows("setup")}
            </Band>
          ) : null}
        </div>
      ) : filter === "all" ? null : (
        <p className="mt-3.5 text-xs text-label-secondary">
          <T>Nothing here.</T>
        </p>
      )}
      {aside.length === 0 ? null : (
        <div className="mt-3.5 flex shrink-0 flex-col gap-2" data-harness-aside="">
          <button
            type="button"
            aria-expanded={asideShown}
            className="flex cursor-pointer items-center gap-1.5 self-start rounded-md text-xs text-label-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => setAsideShown(!asideShown)}
          >
            <ChevronRightIcon aria-hidden className={cn("size-3", asideShown && "rotate-90")} />
            {gt`${{ count: aside.length }} put aside`}
          </button>
          {asideShown ? (
            <div className="flex flex-col overflow-clip rounded-harness-card border border-border">
              <ChatStepRows chats={aside} />
            </div>
          ) : null}
        </div>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {dialog?.type === "card" ? (
          <CardDialogBody
            card={dialog.card}
            busy={busy !== null}
            onAct={(action) => run(dialog.card.id, () => onCardAction(dialog.card, action))}
          />
        ) : dialog?.type === "settings" ? (
          <SettingsDialogBody
            card={dialog.card}
            busy={busy !== null}
            onApprove={() => run(dialog.card.folder, () => onApproveSettings(dialog.card))}
          />
        ) : null}
      </Dialog>
    </>
  );
}

/** "3 chats wait on you", the heading Waiting on you and Today share. */
export function ChatsWaiting({
  count,
  answer,
}: {
  readonly count: number;
  readonly answer: StepsAnswer;
}) {
  const gt = useGT();
  if (count > 0) {
    return gt`${plural({ count }, { one: part`${{ count }} chat waits on you`, other: part`${{ count }} chats wait on you` })}`;
  }
  switch (answer) {
    case "told":
      return gt`Nothing waits on you`;
    case "reading":
      return gt`Reading the chats…`;
    case "partial":
      return gt`Not every ticket could be read`;
    case "silent":
      return gt`No answer about your chats`;
    case "lost":
      return gt`Connection lost`;
  }
}

/** What the heading's count leaves open. */
export function answerNote(
  answer: StepsAnswer,
  count: number,
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (answer) {
    case "told":
      return null;
    case "reading":
      return count === 0 ? null : gt`Reading the chats…`;
    case "partial":
      return gt`Invoyer did not give some chats' tickets, so more may wait.`;
    case "silent":
      return count === 0
        ? gt`Resolver did not say what waits on you.`
        : gt`Resolver did not say it for every chat, so more may wait.`;
    case "lost":
      return count === 0
        ? gt`What waits on you shows again once it is back.`
        : gt`The connection is lost; this is what waited before.`;
  }
}

function Band({
  section,
  title,
  note,
  count,
  children,
}: {
  readonly section: Section;
  readonly title: string;
  readonly note: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const setup = section === "setup";
  return (
    <section aria-label={title}>
      <div className="flex h-7 items-center gap-2 border-b border-border bg-muted px-3">
        <span className={cn("size-2 shrink-0 rounded-sm", SECTION_DOT[section])} />
        <p
          className={cn(
            "text-xs font-semibold",
            setup ? "text-label-secondary" : "text-label-primary",
          )}
        >
          {title}
        </p>
        <p className={cn("grow text-xs", setup ? "text-label-tertiary" : "text-label-secondary")}>
          {note}
        </p>
        <p className="font-mono text-2xs text-label-tertiary">{count}</p>
      </div>
      <div className="flex flex-col border-b border-border [section:last-child>&]:border-b-0">
        {children}
      </div>
    </section>
  );
}

/** One thing that can wait: a proposal, a notice or a piece of setup. */
function ItemRow({
  item,
  age,
  disabled,
  onAct,
  onDismiss,
}: {
  readonly item: WaitingItem;
  readonly age: string;
  readonly disabled: boolean;
  readonly onAct: () => void;
  readonly onDismiss: (noticeId: string) => void;
}) {
  const gt = useGT();
  const setup = item.group === "setup";
  const notice = item.dismissNotice;
  // Nowhere else can a notice be read, so it is never cut. One line of it is as high as any row.
  const whole = notice !== undefined || item.action.type === "notice";
  const line = whole && "mt-1";
  return (
    <div
      className={cn(
        "flex shrink-0 gap-2.5 border-b border-border px-3 last:border-b-0",
        whole
          ? "min-h-9 flex-wrap content-center items-start gap-y-1.5 py-1.25"
          : "h-9 items-center",
      )}
      data-harness-waiting-item={item.id}
    >
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-md",
          setup ? "bg-muted text-label-tertiary" : "bg-warning-subtle text-warning",
        )}
      >
        <WaitingIconGlyph icon={item.icon} />
      </span>
      <p
        className={cn(
          "w-23 shrink-0 font-mono text-xs",
          setup ? "text-label-tertiary" : "font-medium text-accent-text",
          line,
          whole && item.ticket === null && "max-lg:hidden",
        )}
      >
        {item.ticket ?? ""}
      </p>
      <p
        className={cn(
          "min-w-0 grow text-harness-nav text-label-primary",
          !setup && "font-medium",
          whole ? "basis-60 wrap-break-word" : "truncate",
          line,
        )}
      >
        {item.title}
        {item.detail ? (
          <span
            className={cn(
              "text-xs font-normal",
              setup ? "text-label-tertiary" : "text-label-secondary",
            )}
          >
            {` · ${item.detail}`}
          </span>
        ) : null}
      </p>
      <p
        className={cn(
          "w-18 shrink-0 text-right text-xs max-lg:hidden",
          setup ? "text-label-tertiary" : "text-label-secondary",
          line,
        )}
      >
        {age}
      </p>
      <div className="ms-auto flex shrink-0 justify-end gap-1.5 lg:min-w-52">
        {notice === undefined ? null : (
          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => onDismiss(notice)}>
            {gt`Dismiss`}
          </Button>
        )}
        <Button size="xs" variant={setup ? "ghost" : "outline"} disabled={disabled} onClick={onAct}>
          {item.action.label}
        </Button>
      </div>
    </div>
  );
}

/** Agent-written text: rendered as plain text, never as HTML. */
function PlainText({ text }: { readonly text: string }) {
  return (
    <p
      className="whitespace-pre-wrap rounded-harness-card border border-border p-3 text-xs text-label-primary"
      data-harness-card-text=""
    >
      {text}
    </p>
  );
}

function CardDialogBody({
  card,
  busy,
  onAct,
}: {
  readonly card: HarnessOwnerCard;
  readonly busy: boolean;
  readonly onAct: (action: HarnessCardAction) => void;
}) {
  const gt = useGT();
  const proposal = card.proposal;
  const title =
    proposal.kind === "clientDraft"
      ? gt`Reply to the client on ${{ code: card.ticketCode }}`
      : proposal.kind === "task"
        ? gt`New task from ${{ code: card.ticketCode }}`
        : gt`Time entry on ${{ code: card.ticketCode }}`;
  const accept =
    proposal.kind === "clientDraft"
      ? gt`Approve and post`
      : proposal.kind === "task"
        ? gt`Create task`
        : gt`Book ${{ hours: proposal.hours }}h`;
  return (
    <DialogPopup className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {proposal.kind === "clientDraft"
            ? proposal.label
            : proposal.kind === "task"
              ? `${proposal.project.name}${proposal.parentCode ? ` · ${proposal.parentCode}` : ""}`
              : (proposal.chain ?? "")}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {proposal.kind === "task" ? (
          <p className="text-sm font-medium text-label-primary">{proposal.title}</p>
        ) : null}
        {card.unconfirmedAt === null ? null : (
          <p
            role="status"
            className="rounded-md bg-warning-subtle px-2 py-1.5 text-xs text-warning"
          >
            {gt`Invoyer did not confirm the last write. Check Invoyer first.`}
          </p>
        )}
        <PlainText text={proposal.kind === "clientDraft" ? proposal.text : proposal.description} />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => onAct("dismiss")}>
          <T>Dismiss</T>
        </Button>
        <Button disabled={busy} onClick={() => onAct("accept")}>
          {accept}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

function SettingsDialogBody({
  card,
  busy,
  onApprove,
}: {
  readonly card: HarnessSettingsCard;
  readonly busy: boolean;
  readonly onApprove: () => void;
}) {
  return (
    <DialogPopup className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>
          <T>Claude settings in this folder</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Sessions in <Var>{card.folder}</Var> wait until you approve these hooks and permissions
            as they are now.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {card.sources.map((source) => (
          <div key={source.path} className="flex flex-col gap-1">
            <p className="font-mono text-2xs text-label-secondary">{source.path}</p>
            <PlainText text={source.text} />
          </div>
        ))}
      </DialogPanel>
      <DialogFooter>
        <Button disabled={busy} onClick={onApprove}>
          <T>Approve settings</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
