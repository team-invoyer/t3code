import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// What a live step's chat may run on a live server: the commands the owner read in the ticket's
// chat, word for word and as often as they stand there. The chat never asks, so at anything else the step stops.

export interface LiveCommands {
  readonly threadId: string;
  readonly ticket: string;
  /** What goes live. */
  readonly commit: string;
  readonly commands: ReadonlyArray<string>;
  /**
   * Whether this computer still does live work for the ticket's; null when that can't be read now.
   * Asked before each of them.
   */
  readonly isWanted: Effect.Effect<boolean | null>;
  /** The step came to a command it may not run, `note` when that needs a word. Called once. */
  readonly onStop: (
    command: string,
    note: string | null,
    /** Its own commands that ran before, in their order. */
    ran: ReadonlyArray<string>,
  ) => Effect.Effect<void>;
}

const LiveFile = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    ticket: Schema.String,
    commit: Schema.String,
    commands: Schema.Array(Schema.String),
  }),
);
const encodeFile = Schema.encodeEffect(LiveFile);

export const LIVE_STEP_ENDS =
  "The step stops here. Run nothing more on a server and end your turn: the ticket's chat asks the owner.";
export const LIVE_STEP_OVER = `This live step may run only the commands the owner allowed, each as often as it was allowed. This is not one of them. ${LIVE_STEP_ENDS}`;
export const LIVE_STEP_WRITES =
  "A live step changes nothing outside its own folder. Do without it, and name it in your report.";

export const LIVE_STEP_CHANGED =
  "Something on that computer changed what this step may run, so it runs nothing more.";

export const LIVE_STEP_UNWANTED =
  "The owner took the ticket's computer off the list of those this one does live work for.";

export const LIVE_STEP_UNREAD =
  "This computer's settings could not be read just now, so the command did not run. Try the same one again in a minute.";

/**
 * `folder` is one that no agent's command is let write to. The owner's own hooks read there which
 * command may put something live, so each file goes with its step, and one that is not as it was
 * written ends the step.
 */
export const makeLiveCommands = Effect.fn("HarnessGate.liveCommands")(function* (
  folder: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  /** In this process only: nothing on disk can add a command. */
  const steps = new Map<
    string,
    LiveCommands & {
      readonly left: Array<string>;
      readonly ran: Array<string>;
      over: boolean;
      file: { readonly path: string; readonly text: string } | null;
    }
  >();
  if (folder !== undefined) {
    // Nobody works on what a server that stopped has left there.
    yield* fileSystem.readDirectory(folder).pipe(
      Effect.orElseSucceed((): Array<string> => []),
      Effect.flatMap((names) =>
        Effect.forEach(names, (name) =>
          fileSystem.remove(path.join(folder, name), { recursive: true, force: true }),
        ),
      ),
      Effect.ignore({ log: "Warn" }),
    );
  }

  const closeFile = (threadId: string) =>
    Effect.suspend(() => {
      const step = steps.get(threadId);
      const file = step?.file ?? null;
      if (step === undefined || file === null) return Effect.void;
      step.file = null;
      return fileSystem.remove(file.path, { force: true }).pipe(Effect.ignore({ log: "Warn" }));
    });

  return {
    has: (threadId: string) => steps.has(threadId),
    file: (threadId: string) => steps.get(threadId)?.file?.path ?? null,
    /** Whether its file still says what was written there. */
    intact: Effect.fn("HarnessGate.liveIntact")(function* (threadId: string) {
      const file = steps.get(threadId)?.file ?? null;
      if (file === null) return true;
      return yield* fileSystem.lstat(file.path).pipe(
        Effect.flatMap(({ type, mode }) =>
          type === "File" && (mode & 0o077) === 0
            ? Effect.map(fileSystem.readFileString(file.path), (text) => text === file.text)
            : Effect.succeed(false),
        ),
        Effect.orElseSucceed(() => false),
      );
    }),
    /** Whether this is one of the step's own commands that did not run yet; it runs now. */
    take: (threadId: string, command: string) => {
      const step = steps.get(threadId);
      const at = step?.left.indexOf(command.trim()) ?? -1;
      if (step === undefined || step.over || at === -1) return false;
      step.ran.push(...step.left.splice(at, 1));
      return true;
    },
    isWanted: (threadId: string) => steps.get(threadId)?.isWanted ?? Effect.succeed(true),
    /** One of its own, whether or not it may still run. */
    owns: (threadId: string, command: string) =>
      steps.get(threadId)?.commands.includes(command.trim()) === true,
    stop: Effect.fn("HarnessGate.stopLive")(function* (
      threadId: string,
      command: string,
      note: string | null,
    ) {
      const step = steps.get(threadId);
      if (step === undefined || step.over) return;
      step.over = true;
      yield* closeFile(threadId);
      yield* step.onStop(command.trim(), note, step.ran);
    }),
    open: Effect.fn("HarnessGate.openLive")(function* (step: LiveCommands) {
      const commands = step.commands.map((command) => command.trim());
      let file: { readonly path: string; readonly text: string } | null = null;
      if (folder !== undefined && commands.length > 0) {
        const { ticket, commit } = step;
        yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 });
        file = {
          path: path.join(folder, `${step.threadId.replace(/[^\w-]/gu, "_")}.json`),
          text: yield* encodeFile({ version: 1, ticket, commit, commands }),
        };
        // `wx` never follows or replaces what is there.
        yield* fileSystem.writeFileString(file.path, file.text, { mode: 0o600, flag: "wx" });
      }
      steps.set(step.threadId, {
        ...step,
        commands,
        left: [...commands],
        ran: [],
        over: false,
        file,
      });
    }),
    /** It is over. Its chat stays one that runs nothing on a server and asks nobody. */
    close: (threadId: string) =>
      Effect.suspend(() => {
        const step = steps.get(threadId);
        if (step !== undefined) step.over = true;
        return closeFile(threadId);
      }),
  };
});
