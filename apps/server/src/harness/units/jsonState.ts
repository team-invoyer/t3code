import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../config.ts";

export class HarnessStateError extends Schema.TaggedError<HarnessStateError>()(
  "HarnessStateError",
  { file: Schema.String, operation: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Resolver state ${this.file} ${this.operation} failed: ${this.detail}.`;
  }
}

/** One JSON file under the state dir, changed only inside `update`, one change at a time. */
export const jsonState = Effect.fn("HarnessState.make")(function* <T, E>(
  name: string,
  schema: Schema.Codec<T, E>,
  initial: T,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const file = path.join(config.stateDir, name);
  const lock = yield* Semaphore.make(1);
  const json = Schema.fromJsonString(schema);
  const decode = Schema.decodeUnknownEffect(json);
  const encode = Schema.encodeEffect(json);
  const fail = (operation: string) => (cause: { readonly message: string }) =>
    new HarnessStateError({ file: name, operation, detail: cause.message });

  const read = Effect.gen(function* () {
    // One that can't be looked at is no first start: `initial` would then replace it.
    if (!(yield* fileSystem.exists(file))) return initial;
    return yield* fileSystem.readFileString(file).pipe(Effect.flatMap(decode));
  }).pipe(Effect.mapError(fail("read")));

  const write = Effect.fn("HarnessState.write")(
    function* (state: T) {
      const staging = `${file}.tmp`;
      yield* fileSystem.makeDirectory(config.stateDir, { recursive: true });
      yield* fileSystem.writeFileString(staging, yield* encode(state));
      yield* fileSystem.rename(staging, file);
    },
    Effect.mapError(fail("write")),
  );

  const update = <A, X, R>(
    change: (state: T) => Effect.Effect<readonly [A, T], X, R>,
  ): Effect.Effect<A, X | HarnessStateError, R> =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* read;
        const [result, after] = yield* change(before);
        if (after !== before) yield* write(after);
        return result;
      }),
    );

  return { read: lock.withPermits(1)(read), update };
});
