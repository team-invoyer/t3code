import type { ScheduledTask } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";
import * as Keychain from "../accounts/keychain.ts";

// The seal ledger and the run-path check, apart from `SealedTasks` so the scheduled-task
// service (which `SealedTasks` reads) can import the check without a cycle.

// shortcut: one Keychain item holds every seal (~150 bytes each), fine for dozens of tasks;
// split it per task if `security -i` ever refuses a long line.
const LEDGER_ITEM = "scheduled-seals";
export const SWITCHED_OFF =
  "Switched off: this task changed after you approved it. Read it again before switching it on.";
export const NOT_APPROVED = "Switched off: waiting for your approval and a task code.";

const EntrySchema = Schema.Struct({
  code: Schema.String,
  /** The approved text's hash; null once revoked or switched off. */
  digest: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
});
export type Entry = typeof EntrySchema.Type;
const LedgerSchema = Schema.Record(Schema.String, EntrySchema);
export type Ledger = typeof LedgerSchema.Type;

export class SealError extends Schema.TaggedError<SealError>()("SealError", {
  reason: Schema.Literals(["missing", "badCode", "stale", "store"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** Where the approvals live: the login Keychain, outside any file or database an agent writes. */
export class SealLedger extends Context.Service<
  SealLedger,
  {
    readonly read: Effect.Effect<Ledger, SealError>;
    readonly write: (ledger: Ledger) => Effect.Effect<void, SealError>;
  }
>()("t3/harness/scheduled/sealLedger") {
  static readonly layerKeychain = Layer.effect(
    SealLedger,
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      const provide = Effect.provideService(ProcessRunner.ProcessRunner, runner);
      const json = Schema.fromJsonString(LedgerSchema);
      const store = (cause: { readonly message: string }) =>
        new SealError({ reason: "store", detail: cause.message });
      return SealLedger.of({
        read: Keychain.loadToken(LEDGER_ITEM).pipe(
          provide,
          Effect.flatMap((text) =>
            text === null ? Effect.succeed({}) : Schema.decodeEffect(json)(text),
          ),
          Effect.mapError(store),
        ),
        write: Effect.fn("SealLedger.write")(function* (ledger) {
          const text = yield* Schema.encodeEffect(json)(ledger);
          yield* Keychain.storeToken(LEDGER_ITEM, text).pipe(provide);
        }, Effect.mapError(store)),
      });
    }),
  );

  static readonly layerMemory = Layer.sync(SealLedger, () => {
    let ledger: Ledger = {};
    return SealLedger.of({
      read: Effect.sync(() => ledger),
      write: Effect.fn("SealLedger.write")(function* (next) {
        yield* Effect.sync(() => {
          ledger = next;
        });
      }),
    });
  });
}

/** Everything a run does, with its task code, as one text. */
export function sealText(task: ScheduledTask, code: string): string {
  return JSON.stringify([
    code,
    task.title,
    task.prompt,
    task.schedule,
    task.projectId,
    task.threadId,
    task.threadMode ?? null,
    task.sendMode,
    task.workspaceStrategy,
    task.modelSelection,
    task.runtimeMode,
    task.interactionMode,
    task.gateScript ?? null,
  ]);
}

export const digestWith = (digester: Digest.Digest["Service"], task: ScheduledTask, code: string) =>
  digester
    .digest(Digest.sha256, new TextEncoder().encode(sealText(task, code)))
    .pipe(Effect.map(Hex.encode));

export const vouchesWith = (
  digester: Digest.Digest["Service"],
  entry: Entry | undefined,
  task: ScheduledTask,
) =>
  entry === undefined || entry.digest === null
    ? Effect.succeed(false)
    : digestWith(digester, task, entry.code).pipe(Effect.map((digest) => digest === entry.digest));

/**
 * The run-path check alone. The scheduled-task service runs below `SealedTasks` (which reads
 * it), so it reaches the ledger through this instead.
 */
export class SealCheck extends Context.Service<
  SealCheck,
  { readonly mayRun: (task: ScheduledTask) => Effect.Effect<boolean> }
>()("t3/harness/scheduled/sealLedger/SealCheck") {
  static readonly layer = Layer.effect(
    SealCheck,
    Effect.gen(function* () {
      const ledger = yield* SealLedger;
      const digester = yield* Digest.Digest;
      return SealCheck.of({
        mayRun: Effect.fn("SealCheck.mayRun")((task) =>
          ledger.read.pipe(
            Effect.flatMap((all) => vouchesWith(digester, all[task.id], task)),
            Effect.orElseSucceed(() => false),
          ),
        ),
      });
    }),
  );
}

/** Outside Harness (no seal check provided) every task may run. */
export const mayRunScheduled = (task: ScheduledTask) =>
  Effect.serviceOption(SealCheck).pipe(
    Effect.flatMap(
      Option.match({ onNone: () => Effect.succeed(true), onSome: (check) => check.mayRun(task) }),
    ),
  );
