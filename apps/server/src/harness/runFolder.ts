import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";

/** The installed server's own data (`~/.harness/userdata`), not a dev or test server's. */
export const isInstalled = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  return config.stateDir === path.join(home, ".harness", "userdata");
});

/**
 * Where the running server keeps what others on this Mac find it by. The installed one uses
 * `~/.harness/run`, which no agent's command writes to; a dev or test server stays under its own
 * state dir, so it never replaces the live one.
 */
export const runFolder = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  return path.join((yield* isInstalled) ? config.baseDir : config.stateDir, "run");
});
