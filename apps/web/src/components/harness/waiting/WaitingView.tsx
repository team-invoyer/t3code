import { useAtomValue } from "@effect/atom-react";
import type { ChatAtStep, StepsAnswer } from "@t3tools/client-runtime/harness/next-steps";
import { answerNote, waitingHeading } from "@t3tools/client-runtime/harness/step-copy";
import {
  draftLabel,
  type Suggestion,
  WAITING_FILTERS,
  type WaitingFilter,
  type WaitingGroup,
  type WaitingEntry,
  type WaitingItem,
} from "@t3tools/client-runtime/harness/waiting-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessCardAction,
  HarnessOwnerCard,
  HarnessSettingsCard,
} from "@t3tools/contracts/harnessWaiting";
import { useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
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
import { steady } from "~/lib/steadyPresses";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatAge } from "../formatAge";

import { useIsRemoved, useOfflineComputer, usePickComputer } from "../computers";
import { NamedText } from "../NamedText";
import { SuggestionRow } from "../session/SuggestedSessions";
import { ChatStepRows, ComputerName } from "../steps/ChatStepRows";
import { useLostComputer } from "../steps/nextSteps";
import { TicketName, useTicketTitle } from "../TicketName";
import { cardsRefusedAtom } from "./harnessWaitingData";
import { PlainText, SettingsDialogBody } from "./SettingsDialogBody";
import { WaitingIconGlyph } from "./WaitingIcons";

/** A row's computer goes along with every click on it; a screen of one computer leaves it out. */
type On = Partial<Pick<WaitingItem, "environmentId">>;
type Row = WaitingEntry & Partial<Pick<WaitingItem, "key" | "environmentId" | "computer">>;
type SettingsCard = HarnessSettingsCard & On;
const whereOf = ({ environmentId }: On): [] | [EnvironmentId] =>
  environmentId === undefined ? [] : [environmentId];

export interface WaitingViewProps {
  /** Whether the server told which chats wait; an empty list is an answer only then. */
  readonly answer: StepsAnswer;
  /** The computers whose chats may wait unseen. */
  readonly away?: ReadonlyArray<string>;
  /** The names of the computers that are there and can't tell their cards; empty: none. */
  readonly unread?: string;
  /** The chats that stand still until the owner acts, longest wait first. */
  readonly chats: ReadonlyArray<ChatAtStep>;
  /** What else waits in a chat than its next step, by chat. */
  readonly notes?: ReadonlyMap<string, string>;
  readonly aside: ReadonlyArray<ChatAtStep>;
  readonly items: ReadonlyArray<Row>;
  /** The sessions agents suggest; those that only have their chat to open are left out. */
  readonly suggested?: ReadonlyArray<Suggestion>;
  readonly settings: ReadonlyArray<SettingsCard>;
  readonly now: number;
  /** The owner's click on a card: books, posts or creates (accept), or drops it (dismiss). */
  readonly onCardAction: (
    card: HarnessOwnerCard,
    action: HarnessCardAction,
    on?: EnvironmentId,
    seenBrief?: boolean,
  ) => Promise<void>;
  readonly onApproveSettings: (card: HarnessSettingsCard, on?: EnvironmentId) => Promise<void>;
  /** The owner read a notice: it leaves the list. */
  readonly onDismissNotice: (id: string, on?: EnvironmentId) => Promise<void>;
}

type Section = Exclude<WaitingFilter, "all">;

const SECTION_DOT: Record<Section, string> = {
  chats: "bg-warning",
  suggested: "bg-primary",
  bookkeeping: "bg-info",
  setup: "bg-label-tertiary",
};

type OpenDialog =
  | ({ readonly type: "card"; readonly card: HarnessOwnerCard } & On)
  | ({ readonly type: "settings"; readonly card: HarnessSettingsCard } & On)
  | null;

const NOT_REFUSED = Atom.make(false);

export function WaitingView({
  answer,
  away = [],
  unread = "",
  chats,
  notes,
  aside,
  items,
  suggested = [],
  settings,
  now,
  onCardAction,
  onApproveSettings,
  onDismissNotice,
}: WaitingViewProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<WaitingFilter>("all");
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asideShown, setAsideShown] = useState(false);
  const pickComputer = usePickComputer();
  const lost = useLostComputer();
  // A dialog can outlive the connection to its computer.
  const offline = useOfflineComputer(dialog?.environmentId ?? null);
  const isRefused = useAtomValue(
    dialog?.environmentId === undefined ? NOT_REFUSED : cardsRefusedAtom(dialog.environmentId),
  );
  const isRemoved = useIsRemoved(dialog?.environmentId ?? null);
  const shown = isRefused || isRemoved ? null : dialog;
  const age = (since: string | null) => (since === null ? "" : formatAge(since, now, m));
  const inGroup = (group: WaitingGroup) => items.filter((item) => item.group === group);
  const later = suggested.filter(({ state }) => state === "aside");
  const ideas = suggested.filter(({ state }) => state === "open" || state === "ticket");
  const counts: Record<WaitingFilter, number> = {
    all: chats.length + ideas.length + items.length,
    chats: chats.length,
    suggested: ideas.length,
    bookkeeping: inGroup("bookkeeping").length,
    setup: inGroup("setup").length,
  };
  const filterLabel: Record<WaitingFilter, string> = {
    all: gt`All`,
    // The heading counts them.
    chats: gt`Chats`,
    suggested: gt`Suggested ${{ count: counts.suggested }}`,
    bookkeeping: gt`Bookkeeping ${{ count: counts.bookkeeping }}`,
    setup: gt`Setup ${{ count: counts.setup }}`,
  };
  // One that empties while it is picked shows all again.
  const filters = WAITING_FILTERS.filter((key) => key === "all" || counts[key] > 0);
  const filter = filters.includes(picked) ? picked : "all";
  const note = answerNote(answer, chats.length, [], m);
  // "Nothing waits on you" would stand over what does.
  const hasHeading = chats.length > 0 || counts.all === 0 || answer !== "told";

  const run = async (key: string, work: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    // `.finally`, not try/finally: React Compiler skips components with a `finally` clause.
    await work()
      .then(() => setDialog(null))
      .finally(() => setBusy(null));
  };

  const act = (item: Row) => {
    const action = item.action;
    const where = whereOf(item);
    const [environmentId] = where;
    const on: On = environmentId === undefined ? {} : { environmentId };
    switch (action.type) {
      case "thread":
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(action.thread),
        });
        return;
      case "route":
        if (environmentId !== undefined) pickComputer(environmentId);
        void navigate({ to: action.to });
        return;
      case "card":
        setDialog({ type: "card", card: action.card, ...on });
        return;
      case "settings":
        setDialog({ type: "settings", card: action.card, ...on });
        return;
      case "notice":
        void run(item.id, () => onDismissNotice(action.id, ...where));
        return;
    }
  };

  const rows = (group: WaitingGroup) =>
    inGroup(group).map((item) => (
      <ItemRow
        key={item.key ?? item.id}
        item={item}
        age={age(item.since)}
        disabled={busy !== null}
        onAct={() => act(item)}
        onDismiss={(id) => void run(item.id, () => onDismissNotice(id, ...whereOf(item)))}
      />
    ));
  const ideaRows = (list: ReadonlyArray<Suggestion>) =>
    list.map((suggestion) => (
      <SuggestionRow
        key={suggestion.key}
        suggestion={suggestion}
        age={age(suggestion.card.createdAt)}
        onAct={onCardAction}
      />
    ));
  const show = (section: Section) =>
    counts[section] > 0 && (filter === "all" || filter === section);

  return (
    <>
      <div className="flex min-h-7.5 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2">
        {hasHeading ? (
          <h2 className="shrink-0 text-lg font-semibold text-label-primary">
            {waitingHeading(chats.length, answer, m, lost)}
          </h2>
        ) : null}
        <p className="min-w-0 grow basis-40 truncate text-xs text-label-secondary">{note}</p>
        {filters.length < 3 ? null : (
          <ToggleGroup
            aria-label={gt`Filter`}
            value={[filter]}
            onValueChange={(next) => {
              const value = WAITING_FILTERS.find((key) => key === next[0]);
              if (value !== undefined) setPicked(value);
            }}
          >
            {filters.map((key) => (
              <Toggle key={key} value={key}>
                {filterLabel[key]}
              </Toggle>
            ))}
          </ToggleGroup>
        )}
      </div>
      {show("chats") || show("suggested") || show("bookkeeping") || show("setup") ? (
        <div
          className="mt-3.5 flex shrink-0 flex-col overflow-clip rounded-harness-card border border-border"
          data-harness-waiting-list=""
        >
          {show("chats") ? (
            <Band section="chats" title={gt`Your next step`} alone={filters.length < 3}>
              <ChatStepRows
                chats={chats}
                notes={notes}
                onReviewSettings={(threadId) => {
                  const card = settings.find((entry) => entry.threadIds.includes(threadId));
                  if (card === undefined) return;
                  const { environmentId } = card;
                  setDialog({
                    type: "settings",
                    card,
                    ...(environmentId === undefined ? {} : { environmentId }),
                  });
                }}
              />
            </Band>
          ) : null}
          {show("suggested") ? (
            <Band section="suggested" title={gt`Suggested`}>
              {ideaRows(ideas)}
            </Band>
          ) : null}
          {show("bookkeeping") ? (
            <Band section="bookkeeping" title={gt`Bookkeeping`}>
              {rows("bookkeeping")}
            </Band>
          ) : null}
          {show("setup") ? (
            <Band section="setup" title={gt`Setup needs a hand`}>
              {rows("setup")}
            </Band>
          ) : null}
        </div>
      ) : null}
      {aside.length + later.length === 0 ? null : (
        <div className="mt-3.5 flex shrink-0 flex-col gap-2" data-harness-aside="">
          <button
            type="button"
            aria-expanded={asideShown}
            className="flex cursor-pointer items-center gap-1.5 self-start rounded-md text-xs text-label-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => setAsideShown(!asideShown)}
          >
            <ChevronRightIcon aria-hidden className={cn("size-3", asideShown && "rotate-90")} />
            {gt`${{ count: aside.length + later.length }} put aside`}
          </button>
          {asideShown ? (
            <div className="flex flex-col overflow-clip rounded-harness-card border border-border">
              <ChatStepRows chats={aside} />
              {ideaRows(later)}
            </div>
          ) : null}
        </div>
      )}
      {unread === "" ? null : (
        <p className="mt-3.5 text-xs text-label-secondary" role="status">
          {gt`Could not read the cards of ${{ computer: unread }}.`}
        </p>
      )}
      {away.length === 0 ? null : (
        <p className="mt-3.5 text-xs text-label-secondary" data-harness-away="">
          {answerNote("told", 0, away, m)}
        </p>
      )}
      <Dialog
        open={shown !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {shown?.type === "card" ? (
          <CardDialogBody
            card={shown.card}
            where={whereOf(shown)}
            busy={busy !== null || offline !== null}
            onAct={(action) =>
              run(shown.card.id, () => onCardAction(shown.card, action, ...whereOf(shown)))
            }
          />
        ) : shown?.type === "settings" ? (
          <SettingsDialogBody
            card={shown.card}
            busy={busy !== null || offline !== null}
            onApprove={() =>
              run(shown.card.folder, () => onApproveSettings(shown.card, ...whereOf(shown)))
            }
          />
        ) : null}
      </Dialog>
    </>
  );
}

function Band({
  section,
  title,
  alone = false,
  children,
}: {
  readonly section: Section;
  readonly title: string;
  /** The page's heading says already what these are. */
  readonly alone?: boolean;
  readonly children: ReactNode;
}) {
  const setup = section === "setup";
  return (
    <section aria-label={title}>
      {alone ? null : (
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
        </div>
      )}
      <div className="flex flex-col border-b border-border [section:last-child>&]:border-b-0">
        {children}
      </div>
    </section>
  );
}

/** As wide as in the rows of the chats. */
const NAME = "w-23 shrink-0 sm:w-40 lg:w-60 xl:w-72";

/** One thing that can wait: a proposal, a notice or a piece of setup. */
function ItemRow({
  item,
  age,
  disabled,
  onAct,
  onDismiss,
}: {
  readonly item: Row;
  readonly age: string;
  readonly disabled: boolean;
  readonly onAct: () => void;
  readonly onDismiss: (noticeId: string) => void;
}) {
  const gt = useGT();
  const ticketTitle = useTicketTitle(item.environmentId, item.ticket);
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
      {item.ticket === null ? (
        <p className={cn(NAME, whole && "max-lg:hidden")} />
      ) : (
        <TicketName code={item.ticket} title={ticketTitle} className={cn(NAME, line)} />
      )}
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
      {item.computer ? <ComputerName name={item.computer} className={cn(line)} /> : null}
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
          <Button
            {...steady(`${item.environmentId ?? ""} ${notice}`)}
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onDismiss(notice)}
          >
            {gt`Dismiss`}
          </Button>
        )}
        <Button
          {...steady(`${item.environmentId ?? ""} ${item.id}`)}
          size="xs"
          variant={setup ? "ghost" : "outline"}
          disabled={disabled}
          onClick={onAct}
        >
          {item.action.label}
        </Button>
      </div>
    </div>
  );
}

function CardDialogBody({
  card,
  where: [environmentId],
  busy,
  onAct,
}: {
  readonly card: HarnessOwnerCard;
  readonly where: ReturnType<typeof whereOf>;
  readonly busy: boolean;
  readonly onAct: (action: HarnessCardAction) => void;
}) {
  const gt = useGT();
  const ticketTitle = useTicketTitle(environmentId, card.ticketCode);
  const proposal = card.proposal;
  // `SuggestionRow` has a dialog of its own.
  if (proposal.kind === "session") return null;
  const title =
    proposal.kind === "clientDraft"
      ? gt`Reply to the client`
      : proposal.kind === "task"
        ? gt`New task`
        : gt`Time entry`;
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
        <TicketName code={card.ticketCode} title={ticketTitle} />
        <DialogDescription>
          <NamedText
            text={
              proposal.kind === "clientDraft"
                ? (draftLabel(proposal.label) ?? "")
                : proposal.kind === "task"
                  ? `${proposal.project.name}${proposal.parentCode ? ` · ${proposal.parentCode}` : ""}`
                  : (proposal.chain ?? "")
            }
          />
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {proposal.kind === "task" ? (
          <p className="text-sm font-medium text-label-primary">
            <NamedText text={proposal.title} />
          </p>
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
        <Button
          {...steady(card.seen)}
          variant="outline"
          disabled={busy}
          onClick={() => onAct("dismiss")}
        >
          <T>Dismiss</T>
        </Button>
        <Button {...steady(card.seen)} disabled={busy} onClick={() => onAct("accept")}>
          {accept}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
