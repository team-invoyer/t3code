import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

/**
 * The text of a plain file of at most `bytes`: empty when it is not there, `null` when something
 * else is. For folders that agents write in, where a pipe would keep the reader waiting for ever.
 */
export const plainText = Effect.fn("HarnessRepositories.plainText")(
  function* (file: string, bytes: number) {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!(yield* fileSystem.exists(file))) return "";
    const { type, size } = yield* fileSystem.stat(file);
    return type === "File" && size <= bytes ? yield* fileSystem.readFileString(file) : null;
  },
  Effect.orElseSucceed(() => null),
);
