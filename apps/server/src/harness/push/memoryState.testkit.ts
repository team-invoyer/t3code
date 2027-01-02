import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";

/** A state dir in memory, `/state`: reads and writes take no real time, and `files` outlives a restart. */
export const memoryState = (files = new Map<string, string>()) =>
  Layer.mergeAll(
    Layer.succeed(ServerConfig, { stateDir: "/state" } as ServerConfig["Service"]),
    Path.layer,
    FileSystem.layerNoop({
      exists: (path) => Effect.sync(() => files.has(path)),
      makeDirectory: () => Effect.void,
      readFileString: (path) => Effect.sync(() => files.get(path)!),
      writeFileString: (path, text) => Effect.sync(() => void files.set(path, text)),
      rename: (from, to) =>
        Effect.sync(() => {
          files.set(to, files.get(from)!);
          files.delete(from);
        }),
    }),
  );
