// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Digest is effectful; the card digest is a plain function the list and the take both call.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { type HarnessStateError, jsonState } from "../units/jsonState.ts";

// Ported from Harness `time_entries.rs`, `drafts.rs`, `task_drafts.rs`: what an agent proposes
// waits here as a card. Only the owner's click turns one into an Invoyer write (TicketService).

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
export const CardProposal = Schema.Union([TimeEntryProposal, ClientDraftProposal, TaskProposal]);
export type CardProposal = typeof CardProposal.Type;

export const Card = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  ticketCode: Schema.String,
  createdAt: Schema.String,
  status: Schema.Literal("pending"),
  proposal: CardProposal,
  /** Its write went out but Invoyer did not confirm it: check Invoyer before acting again. */
  unconfirmedAt: Schema.optionalKey(Schema.String),
});
export type Card = typeof Card.Type;

const Cards = Schema.Array(Card);

const sortedKeys = (_key: string, value: unknown) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/** What the owner saw: sent with the card and back with the click, so a changed card is refused. */
export const cardDigest = (card: Card): string =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(card, sortedKeys)).digest("hex");

/** null: gone (decided already, or a double click); "stale": changed since the owner saw it. */
export type TakeResult = Card | "stale" | null;

export type ProposeResult =
  | { readonly _tag: "proposed"; readonly card: Card }
  | { readonly _tag: "tooMany"; readonly pending: number };

export class HarnessCards extends Context.Service<
  HarnessCards,
  {
    /** Refused once `maxPending` cards of the same kind from the same thread still wait. */
    readonly propose: (input: {
      readonly threadId: string;
      readonly ticketCode: string;
      readonly proposal: CardProposal;
      readonly maxPending: number;
    }) => Effect.Effect<ProposeResult, HarnessStateError>;
    readonly list: Effect.Effect<ReadonlyArray<Card>, HarnessStateError>;
    /** Removes the card and returns it; with `seen`, only when it is still what the owner saw. */
    readonly take: (id: string, seen?: string) => Effect.Effect<TakeResult, HarnessStateError>;
    /** Puts a taken card back, when the owner's write failed or was not confirmed. */
    readonly restore: (card: Card) => Effect.Effect<void, HarnessStateError>;
  }
>()("t3/harness/mcp/HarnessCards") {}

const make = Effect.gen(function* () {
  const state = yield* jsonState("harness-cards.json", Cards, []);
  const random = yield* SecureRandom.SecureRandom;
  return HarnessCards.of({
    propose: Effect.fn("HarnessCards.propose")(function* (input) {
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const id = yield* random.uuidV4();
      return yield* state.update((cards) =>
        Effect.sync(() => {
          const pending = cards.filter(
            (card) =>
              card.threadId === input.threadId && card.proposal.kind === input.proposal.kind,
          ).length;
          if (pending >= input.maxPending) {
            return [{ _tag: "tooMany", pending } as ProposeResult, cards] as const;
          }
          const card: Card = {
            id,
            threadId: input.threadId,
            ticketCode: input.ticketCode,
            createdAt,
            status: "pending",
            proposal: input.proposal,
          };
          return [{ _tag: "proposed", card } as ProposeResult, [...cards, card]] as const;
        }),
      );
    }),
    list: state.read,
    take: Effect.fn("HarnessCards.take")(function* (id: string, seen?: string) {
      return yield* state.update((cards) => {
        const card = cards.find((entry) => entry.id === id) ?? null;
        const taken: TakeResult =
          card !== null && seen !== undefined && cardDigest(card) !== seen ? "stale" : card;
        const rest =
          taken === card && card !== null ? cards.filter((entry) => entry !== card) : cards;
        return Effect.succeed([taken, rest] as const);
      });
    }),
    restore: Effect.fn("HarnessCards.restore")(function* (card: Card) {
      yield* state.update((cards) =>
        Effect.succeed([
          undefined,
          cards.some((entry) => entry.id === card.id) ? cards : [...cards, card],
        ] as const),
      );
    }),
  });
});

export const layer = Layer.effect(HarnessCards, make);
