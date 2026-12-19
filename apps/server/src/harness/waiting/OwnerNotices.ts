import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { WaitingItem } from "../units/HarnessEngine.ts";
import { jsonState, type HarnessStateError } from "../units/jsonState.ts";

// What Harness tells the owner (an agent's notify_user, every account dry, a held rollover). It
// is listed under Waiting on you and never sent into a thread, where only the agent would read it.

const NoticeSchema = Schema.Struct({
  /** The topic: a new notice with the same topic replaces the open one. */
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  since: Schema.String,
});
export type OwnerNotice = typeof NoticeSchema.Type;
const StateSchema = Schema.Struct({ notices: Schema.Array(NoticeSchema) });
type State = typeof StateSchema.Type;

export class OwnerNotices extends Context.Service<
  OwnerNotices,
  {
    /** Stored once this succeeds; it shows on the next Waiting read. */
    readonly put: (item: WaitingItem) => Effect.Effect<void, HarnessStateError>;
    /** Harness took it back: the wait it described is over. */
    readonly withdraw: (topic: string) => Effect.Effect<void, HarnessStateError>;
    readonly list: () => Effect.Effect<ReadonlyArray<OwnerNotice>, HarnessStateError>;
  }
>()("t3/harness/waiting/OwnerNotices") {}

export const make = Effect.gen(function* () {
  const store = yield* jsonState("harness-owner-notices.json", StateSchema, {
    notices: [],
  } as State);
  const without = (state: State, topic: string) => state.notices.filter((n) => n.id !== topic);
  return OwnerNotices.of({
    put: Effect.fn("OwnerNotices.put")(function* (item) {
      const since = DateTime.formatIso(yield* DateTime.now);
      yield* store.update((state) =>
        Effect.succeed([
          undefined,
          {
            notices: [
              ...without(state, item.topic),
              {
                id: item.topic,
                title: item.title,
                body: item.body,
                threadId: item.threadId,
                since,
              },
            ],
          },
        ] as const),
      );
    }),
    withdraw: Effect.fn("OwnerNotices.withdraw")(function* (topic) {
      yield* store.update((state) =>
        Effect.succeed([
          undefined,
          state.notices.some((notice) => notice.id === topic)
            ? { notices: without(state, topic) }
            : state,
        ] as const),
      );
    }),
    list: Effect.fn("OwnerNotices.list")(function* () {
      return (yield* store.read).notices;
    }),
  });
});

export const layer = Layer.effect(OwnerNotices, make);
