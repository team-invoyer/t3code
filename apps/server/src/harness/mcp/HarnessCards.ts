// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Digest is effectful; the card digest is a plain function the list and the take both call.
import * as NodeCrypto from "node:crypto";

import { ownerText } from "@t3tools/shared/ownerText";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { type HarnessStateError, jsonState } from "../units/jsonState.ts";

// Ported from Harness `time_entries.rs`, `drafts.rs`, `task_drafts.rs`: what an agent proposes
// waits here as a card. Only the owner's click turns one into an Invoyer write (TicketService) or,
// for a suggested session, into a chat (`startSuggestion.ts`).

export const TimeEntryProposal = Schema.Struct({
  kind: Schema.Literal("timeEntry"),
  hours: Schema.Number,
  description: Schema.String,
  chain: Schema.NullOr(Schema.String),
  runningTotal: Schema.NullOr(Schema.String),
});
export const ClientDraftProposal = Schema.Struct({
  kind: Schema.Literal("clientDraft"),
  label: Schema.String,
  text: Schema.String,
});
export const TaskProposal = Schema.Struct({
  kind: Schema.Literal("task"),
  title: Schema.String,
  description: Schema.String,
  parentCode: Schema.NullOr(Schema.String),
  project: Schema.Struct({ id: Schema.Number, name: Schema.String }),
});
export const SessionProposal = Schema.Struct({
  kind: Schema.Literal("session"),
  title: Schema.String,
  why: Schema.String,
  /** What will run, as the agent wrote it; dropped once the card is settled. */
  prompt: Schema.String,
  place: Schema.Literals(["newTicket", "ticket"]),
  project: Schema.NullOr(Schema.Struct({ id: Schema.Number, name: Schema.String })),
  repository: Schema.NullOr(Schema.String),
});
export type SessionProposal = typeof SessionProposal.Type;
export const CardProposal = Schema.Union([
  TimeEntryProposal,
  ClientDraftProposal,
  TaskProposal,
  SessionProposal,
]);
export type CardProposal = typeof CardProposal.Type;

export const Card = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  ticketCode: Schema.String,
  createdAt: Schema.String,
  /** Dismissed: a suggestion the owner refused. Kept so that its chat does not suggest it again. */
  status: Schema.Literals(["pending", "dismissed"]),
  proposal: CardProposal,
  /** Its write went out but Invoyer did not confirm it: check Invoyer before acting again. */
  unconfirmedAt: Schema.optionalKey(Schema.String),
  /** The turn that made it. */
  runId: Schema.optionalKey(Schema.String),
  /** A suggestion put aside until then. */
  asideUntil: Schema.optionalKey(Schema.String),
  /** A started suggestion; without a thread its ticket was made but its chat did not open. */
  started: Schema.optionalKey(
    Schema.Struct({ code: Schema.String, threadId: Schema.NullOr(Schema.String) }),
  ),
});
export type Card = typeof Card.Type;
/** A card of a suggested session. */
export type SessionCard = Card & { readonly proposal: SessionProposal };

const Cards = Schema.Array(Card);

const sortedKeys = (_key: string, value: unknown) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/** What the owner saw: sent with the card and back with the click, so a changed card is refused. */
export const cardDigest = (card: Card): string =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(card, sortedKeys)).digest("hex");

/** null: gone (decided already, a double click, or replaced); "stale": changed since it was seen. */
export type TakeResult = Card | "stale" | null;

export type ProposeResult =
  /** `replaced`: how many open cards it took the place of. */
  | { readonly _tag: "proposed"; readonly card: Card; readonly replaced: number }
  | { readonly _tag: "tooMany"; readonly pending: number }
  /** The same chat suggested this title before; nothing was added. */
  | { readonly _tag: "known"; readonly as: "open" | "started" | "dismissed" };

/** Turned once, before the owner sees it, so what they approve is exactly what goes out. */
function inOwnersWords(proposal: CardProposal): CardProposal {
  switch (proposal.kind) {
    case "timeEntry": {
      const { description, chain, runningTotal } = proposal;
      return {
        ...proposal,
        description: ownerText(description),
        chain: chain === null ? null : ownerText(chain),
        runningTotal: runningTotal === null ? null : ownerText(runningTotal),
      };
    }
    case "clientDraft":
      return { ...proposal, label: ownerText(proposal.label), text: ownerText(proposal.text) };
    case "task":
      return {
        ...proposal,
        title: ownerText(proposal.title),
        description: ownerText(proposal.description),
      };
    case "session":
      return { ...proposal, title: ownerText(proposal.title), why: ownerText(proposal.why) };
  }
}

const isTimeEntryOf = (card: Card, ticketCode: string) =>
  card.proposal.kind === "timeEntry" && card.ticketCode === ticketCode;

export const isSession = (card: Card): card is SessionCard => card.proposal.kind === "session";
/** Nothing is left to decide: dismissed, or its chat is open. */
const isSettled = (card: Card) => card.status === "dismissed" || card.started?.threadId != null;

/** How many settled suggestions are remembered; the oldest ones go first. */
export const MAX_SETTLED = 100;

/** Settled suggestions without their briefs, and no more of them than `MAX_SETTLED`. */
function withoutOldOnes(cards: ReadonlyArray<Card>): ReadonlyArray<Card> {
  let extra = cards.filter(isSettled).length - MAX_SETTLED;
  return cards.flatMap((card) => {
    if (!isSession(card) || !isSettled(card)) return [card];
    if (extra-- > 0) return [];
    return [{ ...card, proposal: { ...card.proposal, prompt: "" } }];
  });
}

const titleKey = (title: string) => title.trim().replace(/\s+/gu, " ").toLowerCase();

/** What became of the title when the chat suggested it before. */
function knownAs(cards: ReadonlyArray<Card>, threadId: string, title: string) {
  const same = cards.filter(
    (card) =>
      isSession(card) &&
      card.threadId === threadId &&
      titleKey(card.proposal.title) === titleKey(title),
  );
  if (same.length === 0) return null;
  if (same.some((card) => card.status === "dismissed")) return "dismissed";
  return same.some((card) => card.started === undefined) ? "open" : "started";
}

export class HarnessCards extends Context.Service<
  HarnessCards,
  {
    /**
     * A time entry takes the place of the ticket's earlier ones, whichever thread made them, so
     * the same work is not booked twice. An unconfirmed one stays: its booking may have reached
     * Invoyer, and the owner has to look. Refused once `maxPending` other cards of the same kind
     * from the same thread still wait.
     */
    readonly propose: (input: {
      readonly threadId: string;
      readonly ticketCode: string;
      readonly proposal: CardProposal;
      readonly maxPending: number;
      readonly runId?: string | undefined;
    }) => Effect.Effect<ProposeResult, HarnessStateError>;
    /** What waits, and the suggestions the owner started; dismissed ones are left out. */
    readonly list: Effect.Effect<ReadonlyArray<Card>, HarnessStateError>;
    /** Removes the card and returns it; with `seen`, only when it is still what the owner saw. */
    readonly take: (id: string, seen?: string) => Effect.Effect<TakeResult, HarnessStateError>;
    /**
     * Puts a taken card back, when the owner's write failed or was not confirmed. A failed time
     * entry stays gone if the ticket got a newer one meanwhile.
     */
    readonly restore: (card: Card) => Effect.Effect<void, HarnessStateError>;
    /**
     * Changes an undecided suggestion and returns it as it was; `change` answers null to take it
     * away. By the owner with `seen`, by its own chat with `threadId`, which can no longer change
     * one whose ticket was made.
     */
    readonly changeSuggestion: (
      id: string,
      by: { readonly seen: string } | { readonly threadId: string },
      change: (card: SessionCard) => Card | null,
    ) => Effect.Effect<TakeResult | "starting", HarnessStateError>;
    /**
     * Runs `start` on the suggestion the owner saw. Until it ends the card is listed as it was and
     * nothing else can start or change it, so two clicks never start two. `start` stores with
     * `keep` how far it came: after a restart the card says that much.
     */
    readonly startSuggestion: <A, E, R>(
      id: string,
      seen: string,
      start: (
        card: SessionCard,
        keep: (card: Card) => Effect.Effect<void, HarnessStateError>,
      ) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<
      { readonly result: A } | "stale" | "starting" | null,
      E | HarnessStateError,
      R
    >;
    /** Each time a card was added, changed or decided, from now on. */
    readonly changes: Stream.Stream<void>;
  }
>()("t3/harness/mcp/HarnessCards") {}

const make = Effect.gen(function* () {
  const stored = yield* jsonState("harness-cards.json", Cards, []);
  const random = yield* SecureRandom.SecureRandom;
  const changed = yield* PubSub.unbounded<void>();
  const update = <A>(
    change: (cards: ReadonlyArray<Card>) => readonly [A, ReadonlyArray<Card>],
  ): Effect.Effect<A, HarnessStateError> =>
    stored
      .update((cards) =>
        Effect.sync(() => {
          const [result, after] = change(cards);
          return [
            { result, news: after !== cards },
            after === cards ? cards : withoutOldOnes(after),
          ] as const;
        }),
      )
      .pipe(
        Effect.tap(({ news }) => (news ? PubSub.publish(changed, undefined) : Effect.void)),
        Effect.map(({ result }) => result),
      );
  /** The suggestions being started right now, as they were when the owner clicked. */
  const starting = new Map<string, SessionCard>();
  const undecided = (
    cards: ReadonlyArray<Card>,
    id: string,
    by: { readonly seen: string } | { readonly threadId: string },
  ): SessionCard | "stale" | "starting" | null => {
    const card = cards.find((entry) => entry.id === id);
    if (card === undefined || !isSession(card) || isSettled(card)) return null;
    if (starting.has(id)) return "starting";
    if ("seen" in by) return cardDigest(card) === by.seen ? card : "stale";
    return card.threadId === by.threadId && card.started === undefined ? card : null;
  };
  const replaced = (cards: ReadonlyArray<Card>, id: string, next: Card | null) =>
    cards.flatMap((entry) => (entry.id !== id ? [entry] : next === null ? [] : [next]));
  const keep = (card: Card) => update((cards) => [undefined, replaced(cards, card.id, card)]);

  return HarnessCards.of({
    propose: Effect.fn("HarnessCards.propose")(function* (input) {
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const id = yield* random.uuidV4();
      return yield* update<ProposeResult>((cards) => {
        const proposal = inOwnersWords(input.proposal);
        const known =
          proposal.kind === "session" ? knownAs(cards, input.threadId, proposal.title) : null;
        if (known !== null) return [{ _tag: "known", as: known }, cards];
        const kept =
          proposal.kind === "timeEntry"
            ? cards.filter(
                (card) =>
                  card.unconfirmedAt !== undefined || !isTimeEntryOf(card, input.ticketCode),
              )
            : cards;
        const pending = kept.filter(
          (card) =>
            card.threadId === input.threadId &&
            card.proposal.kind === proposal.kind &&
            !isSettled(card),
        ).length;
        if (pending >= input.maxPending) return [{ _tag: "tooMany", pending }, cards];
        const card: Card = {
          id,
          threadId: input.threadId,
          ticketCode: input.ticketCode,
          createdAt,
          status: "pending",
          proposal,
          ...(input.runId === undefined ? {} : { runId: input.runId }),
        };
        return [{ _tag: "proposed", card, replaced: cards.length - kept.length }, [...kept, card]];
      });
    }),
    list: Effect.map(stored.read, (cards) =>
      cards.flatMap((card) => (card.status === "dismissed" ? [] : [starting.get(card.id) ?? card])),
    ),
    take: Effect.fn("HarnessCards.take")(function* (id: string, seen?: string) {
      return yield* update<TakeResult>((cards) => {
        // A suggestion is never taken out: `changeSuggestion` and `startSuggestion` decide it.
        const card = cards.find((entry) => entry.id === id && !isSession(entry)) ?? null;
        const taken: TakeResult =
          card !== null && seen !== undefined && cardDigest(card) !== seen ? "stale" : card;
        const rest =
          taken === card && card !== null ? cards.filter((entry) => entry !== card) : cards;
        return [taken, rest];
      });
    }),
    restore: Effect.fn("HarnessCards.restore")(function* (card: Card) {
      yield* update((cards) => {
        const newer =
          card.proposal.kind === "timeEntry" &&
          card.unconfirmedAt === undefined &&
          cards.some(
            (entry) => isTimeEntryOf(entry, card.ticketCode) && entry.createdAt > card.createdAt,
          );
        const same = cards.some((entry) => entry.id === card.id);
        return [undefined, newer || same ? cards : [...cards, card]];
      });
    }),
    changeSuggestion: Effect.fn("HarnessCards.changeSuggestion")(function* (id, by, change) {
      return yield* update<TakeResult | "starting">((cards) => {
        const card = undecided(cards, id, by);
        return card === null || typeof card === "string"
          ? [card, cards]
          : [card, replaced(cards, id, change(card))];
      });
    }),
    startSuggestion: Effect.fn("HarnessCards.startSuggestion")(function* (id, seen, start) {
      const card = yield* update<ReturnType<typeof undecided>>((cards) => {
        const found = undecided(cards, id, { seen });
        // One with a ticket of its own never makes a second one.
        if (found === null || typeof found === "string") return [found, cards];
        if (found.started !== undefined) return [null, cards];
        starting.set(id, found);
        return [found, cards];
      });
      if (card === null || typeof card === "string") return card;
      return yield* start(card, keep).pipe(
        Effect.map((result) => ({ result })),
        Effect.ensuring(
          Effect.suspend(() => {
            starting.delete(id);
            return PubSub.publish(changed, undefined);
          }),
        ),
      );
    }),
    changes: Stream.fromPubSub(changed),
  });
});

export const layer = Layer.effect(HarnessCards, make);
