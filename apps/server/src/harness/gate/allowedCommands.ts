import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

// What a ticket's own chat may run on the live system without another question: the commands of the
// question the owner just answered with "Put it live". Kept in this process only: after a restart, and
// in a chat that was forked from this one, each of them is asked about as every other command is.

export interface AllowedCommands {
  readonly threadId: string;
  readonly commands: ReadonlyArray<string>;
  /** When the owner clicked: their answer can have waited for the checks of its pull request. */
  readonly saidAt: number;
  /** The live check is written down, or the owner said otherwise since. */
  readonly isOver: Effect.Effect<boolean>;
}

const LASTS = Duration.toMillis("30 minutes");

export const makeAllowedCommands = () => {
  const allowed = new Map<
    string,
    {
      readonly left: Array<string>;
      readonly until: number;
      readonly isOver: Effect.Effect<boolean>;
    }
  >();
  return {
    allow: ({ threadId, commands, saidAt, isOver }: AllowedCommands) =>
      Effect.sync(() => {
        const left = commands.map((command) => command.trim());
        allowed.set(threadId, { left, until: saidAt + LASTS, isOver });
      }),
    /** Answers how many of them had not run yet. */
    end: (threadId: string) =>
      Effect.sync(() => {
        const left = allowed.get(threadId)?.left.length ?? 0;
        allowed.delete(threadId);
        return left;
      }),
    /** Whether the chat may run this one now, word for word; it is used up with that. */
    take: Effect.fn("HarnessGate.takeAllowed")(function* (threadId: string, command: string) {
      const entry = allowed.get(threadId);
      if (entry === undefined || !entry.left.includes(command.trim())) return false;
      if ((yield* Clock.currentTimeMillis) >= entry.until || (yield* entry.isOver)) {
        allowed.delete(threadId);
        return false;
      }
      // Two calls at once can both have come this far.
      const at = entry.left.indexOf(command.trim());
      if (at === -1 || allowed.get(threadId) !== entry) return false;
      entry.left.splice(at, 1);
      return true;
    }),
  };
};
