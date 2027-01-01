import { useAtomValue } from "@effect/atom-react";
import {
  suggestedInTurn,
  type Suggestion,
  suggestions,
} from "@t3tools/client-runtime/harness/waiting-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { sessionEmoji } from "@t3tools/client-runtime/harness/session-emoji";
import { waitsForOwner } from "@t3tools/client-runtime/harness/step-copy";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { HarnessCardAction, HarnessOwnerCard } from "@t3tools/contracts/harnessWaiting";
import { Link } from "@tanstack/react-router";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import { type ReactNode, useRef, useState } from "react";

import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useNowMinute } from "~/hooks/useNowMinute";
import { steady } from "~/lib/steadyPresses";
import { cn } from "~/lib/utils";
import { useQuietThreadShells, useQuietThreadShellSelector } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";

import { computersAtom, useOfflineComputer } from "../computers";
import { NamedText } from "../NamedText";
import { SessionEmoji } from "../status/SessionEmoji";
import { ComputerName } from "../steps/ChatStepRows";
import { useChatStep } from "../steps/nextSteps";
import { actOnCardCommand, cardsOf, told, useWaitingWrites } from "../waiting/harnessWaitingData";
import { HarnessPillButton } from "./HarnessPillButton";
import { PlainText } from "../waiting/SettingsDialogBody";

export type OnSuggestion = (
  card: HarnessOwnerCard,
  action: HarnessCardAction,
  on: EnvironmentId,
  seenBrief?: boolean,
) => Promise<void>;

const TEXT_LINK =
  "shrink-0 rounded-md text-xs font-medium text-accent-text outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/** What the owner can answer. Start is the quiet button: a screen's loud one is its next step. */
function Answers({
  suggestion: { card, state, environmentId },
  size,
  onAct,
  onView,
}: {
  readonly suggestion: Suggestion;
  /** Paper S1 and S2: 26px in a chat, 24px in a list. */
  readonly size: "chat" | "row";
  readonly onAct: OnSuggestion;
  /** Opens the view with the whole brief; null in it. */
  readonly onView: (() => void) | null;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const offline = useOfflineComputer(environmentId) !== null;
  const mayAct = useAtomValue(actOnCardCommand.permissionAtom(environmentId));
  const act = (action: HarnessCardAction) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void onAct(card, action, environmentId, action === "accept" && onView === null).finally(() => {
      inFlight.current = false;
      setBusy(false);
    });
  };
  const disabled = busy || offline || !mayAct;
  const height = size === "chat" ? "h-6.5" : undefined;
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1.5" data-harness-suggestion-answers="">
      <HarnessPillButton
        {...steady(card.seen)}
        tone="ghost"
        className={cn(height, size === "chat" ? "px-2" : "px-1.5")}
        disabled={disabled}
        onClick={() => act("dismiss")}
      >
        {gt`Dismiss`}
      </HarnessPillButton>
      {state === "open" ? (
        <HarnessPillButton
          {...steady(card.seen)}
          className={cn(height, size === "chat" && "px-3")}
          disabled={disabled}
          onClick={() => act("later")}
        >
          {gt`Later`}
        </HarnessPillButton>
      ) : null}
      {card.started === undefined ? (
        <HarnessPillButton
          {...steady(card.seen)}
          tone="quiet"
          className={cn(height, size === "chat" ? "px-3.5" : "px-3")}
          disabled={disabled}
          // The server says which one the owner has to read first, and an older one says nothing.
          onClick={onView === null || card.startsAt === "row" ? () => act("accept") : onView}
        >
          {gt({ context: "verb, start a suggested session" })`Start`}
        </HarnessPillButton>
      ) : (
        <Link to="/tickets/$code" params={{ code: card.started.code }} className={TEXT_LINK}>
          {gt`Open ticket`}
        </Link>
      )}
    </div>
  );
}

function useWhy({ card, state }: Suggestion): string {
  const gt = useGT();
  if (card.unconfirmedAt !== null) {
    return gt`Invoyer did not confirm the last write. Check Invoyer first.`;
  }
  return state === "ticket"
    ? gt`${{ code: card.started?.code ?? "" }} is made, but its chat did not open.`
    : card.proposal.why;
}

/** The title, which opens the whole brief: exactly what Start hands over. */
function Title({
  suggestion,
  className,
  place,
  onAct,
  open,
  setOpen,
}: {
  readonly suggestion: Suggestion;
  readonly className: string;
  readonly place: string;
  readonly onAct: OnSuggestion;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}) {
  const gt = useGT();
  const why = useWhy(suggestion);
  const { proposal, worksOn } = suggestion.card;
  const { title, prompt } = proposal;
  return (
    <>
      <button
        type="button"
        className={cn(
          "max-w-full cursor-pointer self-start rounded-md text-start wrap-break-word text-label-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          className,
        )}
        onClick={() => setOpen(true)}
      >
        <NamedText text={title} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <NamedText text={title} />
            </DialogTitle>
            <DialogDescription>{place}</DialogDescription>
            <p className="text-xs wrap-anywhere text-label-primary">
              {worksOn === undefined ? (
                gt`No repository on this computer`
              ) : (
                <T>
                  Works in{" "}
                  <span className="font-mono">
                    <Var>{worksOn}</Var>
                  </span>
                </T>
              )}
            </p>
          </DialogHeader>
          <DialogPanel>
            <p className="text-sm wrap-break-word text-label-primary">
              <NamedText text={why} />
            </p>
            <PlainText text={prompt} />
          </DialogPanel>
          <DialogFooter>
            <Answers
              suggestion={suggestion}
              size="chat"
              onView={null}
              onAct={(...click) => onAct(...click).then(() => setOpen(false))}
            />
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

const ends = (text: string) => (/[.!?…]$/u.test(text) ? text : `${text}.`);

/** One suggestion under the answer that made it (Paper S1). */
function SuggestionCard({
  suggestion,
  onAct,
}: {
  readonly suggestion: Suggestion;
  readonly onAct: OnSuggestion;
}) {
  const gt = useGT();
  const why = useWhy(suggestion);
  const [open, setOpen] = useState(false);
  const { card, state, computer } = suggestion;
  const { place: where, project } = card.proposal;
  const code = card.ticketCode;
  const place =
    where === "ticket"
      ? computer === ""
        ? gt`Part of ${{ code }}.`
        : gt`Part of ${{ code }}, on ${{ computer }}.`
      : computer === ""
        ? gt`New ticket in ${{ project: project?.name ?? "" }}.`
        : gt`New ticket in ${{ project: project?.name ?? "" }}, on ${{ computer }}.`;
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-harness-card border border-border bg-card px-3.5 py-3"
      data-harness-suggestion={card.id}
    >
      <div className="flex min-w-0 grow basis-72 flex-col gap-0.5">
        <p className="text-2xs font-semibold text-accent-text">
          {state === "aside" ? gt`Suggested, put aside until the morning` : gt`Suggested`}
        </p>
        <Title
          suggestion={suggestion}
          className="text-sm font-semibold"
          place={place}
          onAct={onAct}
          open={open}
          setOpen={setOpen}
        />
        <p className="text-xs wrap-break-word text-label-secondary">
          <NamedText text={state === "ticket" ? why : `${ends(why)} ${place}`} />
        </p>
      </div>
      <Answers suggestion={suggestion} size="chat" onAct={onAct} onView={() => setOpen(true)} />
    </div>
  );
}

type Going = "working" | "waits" | "archived" | "started";
const goingOf = (chat: HarnessChatStep | null): Going =>
  chat === null
    ? "started"
    : ["working", "held", "units"].includes(chat.step.kind)
      ? "working"
      : waitsForOwner(chat)
        ? "waits"
        : "started";

/** What is left of a started suggestion: one line that leads to its chat. */
function StartedLine({
  suggestion: { card },
  chat,
}: {
  readonly suggestion: Suggestion;
  readonly chat: ScopedThreadRef;
}) {
  const gt = useGT();
  const step = useChatStep(chat);
  const archived = useQuietThreadShellSelector(chat, (shell) => shell?.archivedAt != null);
  const going = archived ? "archived" : goingOf(step);
  const label: Record<Going, string> = {
    working: gt`Started, working`,
    waits: gt`Started, waits on you`,
    archived: gt`Started, archived`,
    started: gt`Started`,
  };
  return (
    <div
      className="flex min-h-10 items-center gap-2.5 rounded-harness-card border border-border bg-muted px-3.5 py-1.5"
      data-harness-suggestion={card.id}
      data-harness-suggestion-started={going}
    >
      <SessionEmoji emoji={archived ? null : sessionEmoji({ state: "ready", chat: step })} />
      <span className="shrink-0 font-mono text-xs font-medium text-accent-text">
        {card.started?.code}
      </span>
      <span className="min-w-0 grow text-harness-nav font-medium wrap-break-word text-label-primary">
        {card.proposal.title}
      </span>
      <span className="shrink-0 text-xs text-label-secondary">{label[going]}</span>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(chat)}
        className={TEXT_LINK}
      >
        {gt({ context: "verb, opens the chat" })`Open`}
      </Link>
    </div>
  );
}

/** One suggestion under Waiting on you (Paper S2). */
export function SuggestionRow({
  suggestion,
  age,
  onAct,
}: {
  readonly suggestion: Suggestion;
  readonly age: string;
  readonly onAct: OnSuggestion;
}) {
  const gt = useGT();
  const why = useWhy(suggestion);
  const [open, setOpen] = useState(false);
  const { card, computer } = suggestion;
  const { proposal } = card;
  const code = card.ticketCode;
  const place =
    proposal.place === "ticket" ? gt`part of ${{ code }}` : gt`from ${{ code }} · new ticket`;
  return (
    <div
      className="flex min-h-13 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border px-3 py-2 last:border-b-0"
      data-harness-suggestion={card.id}
    >
      <p className="w-31.5 shrink-0 truncate text-xs text-label-primary max-lg:hidden">
        {proposal.project?.name ?? ""}
      </p>
      <div className="flex min-w-0 grow basis-60 flex-col">
        <Title
          suggestion={suggestion}
          className="text-harness-nav leading-4.5 font-medium"
          place={place}
          onAct={onAct}
          open={open}
          setOpen={setOpen}
        />
        <p className="text-xs wrap-break-word text-label-secondary">
          <NamedText text={why} />
        </p>
      </div>
      <p className="w-40 shrink-0 text-xs text-label-secondary max-lg:w-auto">{place}</p>
      {computer === "" ? null : <ComputerName name={computer} />}
      <p className="w-18 shrink-0 text-right text-xs text-label-secondary max-lg:hidden">{age}</p>
      <div className="ms-auto flex shrink-0 justify-end lg:min-w-52">
        <Answers suggestion={suggestion} size="row" onAct={onAct} onView={() => setOpen(true)} />
      </div>
    </div>
  );
}

const NONE: ReadonlyArray<HarnessOwnerCard> = [];

/** What one turn of a chat suggested; most turns suggest nothing, and their rows never change. */
const turnCardsAtom = Atom.family((key: string) => {
  const [environmentId, threadId, runId] = JSON.parse(key) as [EnvironmentId, string, string];
  return Atom.make((get): ReadonlyArray<HarnessOwnerCard> => {
    const mine = suggestedInTurn(told(get(cardsOf(environmentId))), threadId, runId);
    return mine.length === 0 ? NONE : mine;
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel(`harness:turn-suggestions:${key}`));
});

/** The sessions an agent suggested in this turn, under its answer. */
export function SuggestedSessions({
  threadRef,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: string;
}): ReactNode {
  const { environmentId, threadId } = threadRef;
  const cards = useAtomValue(turnCardsAtom(JSON.stringify([environmentId, threadId, runId])));
  return cards.length === 0 ? null : (
    <TurnSuggestions environmentId={environmentId} cards={cards} />
  );
}

function TurnSuggestions({
  environmentId,
  cards,
}: {
  readonly environmentId: EnvironmentId;
  readonly cards: ReadonlyArray<HarnessOwnerCard>;
}) {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const computers = useAtomValue(computersAtom);
  const { actOnCard } = useWaitingWrites();
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const computer =
    computers.length > 1
      ? (computers.find((entry) => entry.environmentId === environmentId)?.name ?? "")
      : "";
  // In the order the agent made them.
  const shown = suggestions([{ environmentId, computer, cards }], shells, now).toReversed();
  return (
    <section
      aria-label={gt`Suggested`}
      className="flex max-w-160 flex-col gap-2 pt-2.5"
      data-harness-suggestions=""
    >
      {shown.map((suggestion) =>
        suggestion.chat === null ? (
          <SuggestionCard
            key={suggestion.key}
            suggestion={suggestion}
            onAct={(card, action, on, seenBrief) => actOnCard(on, card, action, seenBrief)}
          />
        ) : (
          <StartedLine key={suggestion.key} suggestion={suggestion} chat={suggestion.chat} />
        ),
      )}
    </section>
  );
}
