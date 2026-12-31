import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import { jsonState } from "./jsonState.ts";

it.layer(NodeServices.layer)("a state file", (it) => {
  it.effect("that can't be looked at is no first start, and stays as it is", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const file = (yield* Path.Path).join((yield* ServerConfig).stateDir, "names.json");
      const names = Schema.Array(Schema.String);
      const store = yield* jsonState("names.json", names, []);
      assert.deepStrictEqual(yield* store.read, []);
      yield* store.update(() => Effect.succeed([undefined, ["web"]] as const));
      const refused = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "access",
      });
      const unseen = yield* jsonState("names.json", names, []).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fileSystem,
          exists: () => Effect.fail(refused),
        }),
      );
      assert.strictEqual((yield* Effect.flip(unseen.read)).operation, "read");
      yield* Effect.flip(unseen.update((kept) => Effect.succeed([undefined, [...kept, "api"]])));
      assert.strictEqual(yield* fileSystem.readFileString(file), '["web"]');
    }).pipe(Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "json-state-" }))),
  );
});
