import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const RUN = "0a1b2c3d";
/** A later one of the same ticket. */
export const NEXT_RUN = "1f2e3d4c";
export const TREE = "aaaaaaaaaaaa1111111111111111111111111111";
export const COMMIT = "bbbbbbbbbbbb2222222222222222222222222222";

/** What the security review of a change without an open finding leaves in its test. */
export const CLEAR = {
  state: "clear",
  by: "codex",
  found: 2,
  fixed: 2,
  open: [],
  known: 1,
  note: null,
};

/** A finished test as the script writes it. */
export const testRecord = (over: Readonly<Record<string, unknown>> = {}) => ({
  version: 1,
  ticket: "ABC-160",
  title: "Hide one brand",
  run: RUN,
  repo: "team/app",
  branch: "fix/ABC-160-brand",
  computer: "Mac A",
  state: "ready",
  startedAt: "2026-12-22T09:00:00Z",
  updatedAt: "2026-12-22T09:14:00Z",
  readyAt: "2026-12-22T09:14:00Z",
  screen: true,
  noScreenReason: null,
  risky: false,
  riskReasons: [],
  checks: [
    { n: 1, title: "The menu", state: "passed", note: null, picture: "menu.png", tries: 0 },
    { n: 2, title: "The search", state: "passed", note: "one fault", picture: null, tries: 1 },
  ],
  pictures: [
    { file: "menu.png", caption: "Menu before", pair: "menu", side: "before" },
    { file: "menu-now.png", caption: "Menu now", pair: "menu", side: "now" },
  ],
  faultsFixed: 1,
  minutes: 2,
  ask: [{ do: "Open the menu", see: "The brand is not in the list" }],
  address: { url: "https://mac-a.example.ts.net/", account: "test@example.com" },
  noAddressReason: null,
  decided: ["Old links lead to the category"],
  notTested: ["How soon search engines drop it"],
  rejected: [],
  security: CLEAR,
  installer: null,
  simulator: null,
  goesLive: "The merge puts it live.",
  pullRequest: { number: 42, url: "https://github.com/team/app/pull/42" },
  commit: COMMIT,
  tree: TREE,
  base: "main",
  live: null,
  liveJob: null,
  ...over,
});

/** The folder of tests in the test's own home. */
export const testsFolder = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* HostProcess.HomeDirectory, ".claude", "test-results");
});

/** Writes `result.json` as the script does: beside it first, then renamed. A string stays as it is. */
export const writeRecord = Effect.fnUntraced(function* (
  record: string | Readonly<Record<string, unknown>>,
  { ticket = "ABC-160", run = RUN } = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(yield* testsFolder, ticket, run);
  yield* fileSystem.makeDirectory(folder, { recursive: true });
  const staging = path.join(folder, "result.json.tmp");
  yield* fileSystem.writeFileString(
    staging,
    typeof record === "string" ? record : encodeJson(record),
  );
  yield* fileSystem.rename(staging, path.join(folder, "result.json"));
  return folder;
});
