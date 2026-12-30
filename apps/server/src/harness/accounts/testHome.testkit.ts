// oxlint-disable effecttsgo/node-builtin-import -- a home that exists before any test's layer is built
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterAll, assert } from "@effect/vitest";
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

/** What the owner's settings hold for a session to start: a sign-off hook in their own folder. */
const ownerSettings = {
  hooks: {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ type: "command", command: "$HOME/.claude/hooks/gate.sh" }] },
    ],
  },
};

/** Puts a settings file and hook scripts into `home`. A string is written as it is. */
export const writeOwnerRules = (
  home: string,
  settings: unknown = ownerSettings,
  scripts: ReadonlyArray<string> = ["gate.sh"],
): void => {
  const hooks = NodePath.join(home, ".claude", "hooks");
  NodeFS.mkdirSync(hooks, { recursive: true });
  for (const name of scripts) NodeFS.writeFileSync(NodePath.join(hooks, name), "#!/bin/sh\n");
  NodeFS.writeFileSync(
    NodePath.join(home, ".claude", "settings.json"),
    typeof settings === "string" ? settings : JSON.stringify(settings),
  );
};

/** An empty home for the test file's time. */
export const emptyHome = (): string => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), PREFIX));
  afterAll(() => NodeFS.rmSync(home, { recursive: true, force: true }));
  return home;
};

/** A home with the owner's Claude rules: without them no session starts. */
export const homeWithRules = (): string => {
  const home = emptyHome();
  writeOwnerRules(home);
  return home;
};
