import { assert } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

const PREFIX = "harness-accounts-home-";

/** A temporary home. Merge it into the test's own layer, not only into the service under test. */
export const temporaryHome = Layer.effect(
  HostProcess.HomeDirectory,
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectoryScoped({ prefix: PREFIX })),
);

/** The home a test may write in. Without `temporaryHome` it would be the developer's own. */
export const testHome = Effect.gen(function* () {
  const home = yield* HostProcess.HomeDirectory;
  assert.include(home, PREFIX, "this test has no temporary home");
  return home;
});
