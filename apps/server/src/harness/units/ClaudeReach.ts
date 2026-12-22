import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { loadUndici, makeHttp1Dispatcher } from "../../outboundHttp.ts";
import { readClaudeSettingsEnv } from "../../provider/Drivers/ClaudeSkills.ts";

const API_HOST = "https://api.anthropic.com";
const ANSWER_WITHIN = "10 seconds";

export class ClaudeReach extends Context.Service<
  ClaudeReach,
  {
    /**
     * Whether Claude's API host answers a session with this environment, over its base URL and
     * proxy. Any HTTP answer counts; the request carries no credentials.
     */
    readonly answers: (environment: NodeJS.ProcessEnv) => Effect.Effect<boolean>;
  }
>()("t3/harness/units/ClaudeReach") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return ClaudeReach.of({
    answers: Effect.fn("ClaudeReach.answers")(function* (environment) {
      const settings = yield* readClaudeSettingsEnv({ homePath: "" }, undefined, environment).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      const baseUrl = settings.ANTHROPIC_BASE_URL ?? environment.ANTHROPIC_BASE_URL;
      const proxy = {
        httpProxy: settings.HTTP_PROXY ?? environment.http_proxy ?? environment.HTTP_PROXY ?? "",
        httpsProxy:
          settings.HTTPS_PROXY ?? environment.https_proxy ?? environment.HTTPS_PROXY ?? "",
        noProxy: settings.NO_PROXY ?? environment.no_proxy ?? environment.NO_PROXY ?? "",
      };
      const undici = loadUndici();
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => makeHttp1Dispatcher(undici, {}, proxy)),
        (dispatcher) =>
          Effect.promise((signal) =>
            undici.request(baseUrl?.trim() || API_HOST, { method: "HEAD", dispatcher, signal }),
          ).pipe(Effect.timeout(ANSWER_WITHIN), Effect.exit, Effect.map(Exit.isSuccess)),
        (dispatcher) => Effect.promise(() => dispatcher.destroy()),
      );
    }),
  });
});

export const layer = Layer.effect(ClaudeReach, make);
