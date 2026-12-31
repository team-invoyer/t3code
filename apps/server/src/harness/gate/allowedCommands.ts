import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

// What a ticket's own chat may run on the live system without another question: the commands of the
// question the owner just answered with "Put it live". Kept in this process only: after a restart, and
// in a chat that was forked from this one, each of them is asked about as every other command is.

export interface AllowedCommands {
  readonly ticket: string;
  /** The chat that asked, and the only one that may run them. */
  readonly threadId: string;
  /** The question they are from. */
  readonly requestId: string;
  readonly commands: ReadonlyArray<string>;
  /** When the owner clicked: their answer can have waited for the checks of its pull request. */
  readonly saidAt: number;
  /** The live check is written down, or the owner said otherwise since. */
  readonly isOver: Effect.Effect<boolean>;
}

/** Of a ticket's last answer that allowed any. */
export interface CommandsLeft {
  readonly requestId: string;
  readonly left: number;
  /** Its chat may still run them; otherwise they wait for another answer. */
  readonly mayRun: boolean;
}

const LASTS = Duration.toMillis("30 minutes");

export const makeAllowedCommands = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  /** By ticket, until the next answer. One whose commands all ran stays: it says that they did. */
  const allowed = new Map<
    string,
    {
      readonly threadId: string;
      readonly requestId: string;
      readonly left: Array<string>;
      readonly until: number;
      readonly isOver: Effect.Effect<boolean>;
      hasEnded: boolean;
    }
  >();
  const turn = yield* SubscriptionRef.make(0);
  const changed = SubscriptionRef.update(turn, (at) => at + 1);
  type Entry = Parameters<typeof allowed.set>[1];
  const isOver = Effect.fnUntraced(function* (entry: Entry) {
    if (entry.hasEnded || (yield* Clock.currentTimeMillis) >= entry.until) return true;
    return yield* entry.isOver;
  });
  return {
    allow: Effect.fn("HarnessGate.allowCommands")(function* (input: AllowedCommands) {
      const { ticket, threadId, requestId, commands, saidAt, isOver } = input;
      const left = commands.map((command) => command.trim());
      const until = saidAt + LASTS;
      allowed.set(ticket, { threadId, requestId, left, until, isOver, hasEnded: false });
      yield* changed;
      const now = yield* Clock.currentTimeMillis;
      yield* changed.pipe(Effect.delay(Math.max(0, until - now)), Effect.forkIn(scope));
    }),
    /** None of the ticket's runs any more. Answers the chat that has some left, else null. */
    end: (ticket: string) =>
      Effect.suspend(() => {
        const entry = allowed.get(ticket);
        if (entry === undefined || entry.left.length === 0) return Effect.succeed(null);
        allowed.delete(ticket);
        return Effect.as(changed, entry.threadId);
      }),
    /** Null when this server knows of none, or they were ended. */
    left: Effect.fn("HarnessGate.commandsLeft")(function* (ticket: string) {
      const entry = allowed.get(ticket);
      if (entry === undefined) return null;
      const { requestId, left } = entry;
      const mayRun = left.length > 0 && !(yield* isOver(entry));
      return { requestId, left: left.length, mayRun } satisfies CommandsLeft;
    }),
    changes: SubscriptionRef.changes(turn).pipe(Stream.drop(1), Stream.as(undefined)),
    /** Whether the chat may run this one now, word for word; it is used up with that. */
    take: Effect.fn("HarnessGate.takeAllowed")(function* (threadId: string, command: string) {
      const asked = command.trim();
      const found = [...allowed].find(
        ([, entry]) => entry.threadId === threadId && entry.left.includes(asked),
      );
      if (found === undefined) return false;
      const [ticket, entry] = found;
      if (yield* isOver(entry)) {
        entry.hasEnded = true;
        return false;
      }
      // Two calls at once can both have come this far.
      const at = entry.left.indexOf(asked);
      if (at === -1 || entry.hasEnded || allowed.get(ticket) !== entry) return false;
      entry.left.splice(at, 1);
      yield* changed;
      return true;
    }),
  };
});
