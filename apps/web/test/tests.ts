import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessTest,
  HarnessTestCheckState,
  HarnessTestQuestion,
  HarnessTestRecord,
  HarnessTestState,
} from "@t3tools/contracts/harnessTests";
import type { AssetCreateUrlResult } from "@t3tools/contracts/assets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { testQuery } from "~/components/harness/tests/testsData";
import { assetEnvironment } from "~/state/assets";
import { environmentSession } from "~/state/session";

import { knownComputers, MAC_B } from "./computers";

export const TEST_COMPUTER = EnvironmentId.make("mac-a");

const STATES: Record<string, HarnessTestCheckState> = {
  p: "passed",
  t: "testing",
  f: "fixing",
  w: "waiting",
};

/** One check per letter: passed, testing, fixing, waiting. */
export const testChecks = (states: string, titles: ReadonlyArray<string> = []) =>
  [...states].map((state, place) => ({
    n: place + 1,
    title: titles[place] ?? `Check ${place + 1}`,
    state: STATES[state]!,
    note: null,
    picture: null,
    tries: state === "f" ? 1 : 0,
  }));

const picture = (file: string, caption: string, side: "before" | "now" | null = null) => ({
  file,
  caption,
  pair: side === null ? null : "menu",
  side,
});

const RECORD: HarnessTestRecord = {
  title: "Hide one brand in the Latvian shop",
  computer: "Mac A",
  startedAt: "2026-12-29T13:46:00Z",
  readyAt: "2026-12-29T14:00:00Z",
  screen: true,
  noScreenReason: null,
  risky: false,
  riskReasons: [],
  checks: testChecks("pppppp"),
  pictures: [
    picture("before.png", "Brand menu before", "before"),
    picture("now.png", "Brand menu now", "now"),
    picture("search.png", "Search finds nothing"),
    picture("shop.png", "Lithuanian shop, unchanged"),
    picture("phone.png", "On the phone"),
  ],
  faultsFixed: 1,
  minutes: 2,
  repo: "team/shop",
  branch: "fix/ABC-330-hide-brand",
  ask: [
    { do: "Open the brand menu", see: "Kokkur is not in the list" },
    { do: 'Search for "kokkur"', see: "Nothing is found, no empty cards" },
    { do: "Open the Lithuanian shop", see: "Kokkur is still there" },
  ],
  address: { url: "https://mac-a.example.ts.net/lv/", account: null },
  noAddressReason: null,
  installer: null,
  simulator: null,
  decided: ["Old links to its products open their category."],
  notTested: ["How soon Google drops the pages."],
  rejected: [],
  security: { state: "clear", by: "codex", found: 1, fixed: 1, open: [], known: 0, note: null },
  goesLive: "Merges pull request 412. The shop updates itself.",
  pullRequest: { number: 412, url: null },
  commit: null,
  tree: null,
  base: "main",
  live: null,
  liveJob: null,
};

export const TEST_ANSWERS = ["Works, put it live", "Works, not live yet", "Not right"];

export const testQuestion = (over: Partial<HarnessTestQuestion> = {}): HarnessTestQuestion => ({
  kind: "test-ok",
  threadId: ThreadId.make("thread-test"),
  requestId: RuntimeRequestId.make("request-test"),
  askedAt: "2026-12-29T14:00:00Z",
  text: "ABC-330 is tested. test-ok aaaaaaaaaaaa",
  options: TEST_ANSWERS,
  ...over,
});

/** A ticket's test as the server sends it; with `record: null` as one of a newer version. */
export function harnessTest(
  state: HarnessTestState | null,
  {
    record,
    ...over
  }: Partial<Omit<HarnessTest, "record" | "state">> & {
    readonly record?: Partial<HarnessTestRecord> | null;
  } = {},
): HarnessTest {
  return {
    ticket: "ABC-330",
    run: "3f9a2c1e",
    state,
    updatedAt: "2026-12-29T14:00:00Z",
    revision: "r1",
    question: null,
    ...over,
    record: record === null ? null : { ...RECORD, ...record },
  };
}

/** The pictures of a test on one computer, under these addresses; null is one that can't be read. */
const pictureSeeds = (
  environmentId: EnvironmentId,
  test: Pick<HarnessTest, "ticket" | "run">,
  addresses: Readonly<Record<string, string | null>>,
) => {
  const connection = environmentSession.preparedConnectionAtom(environmentId);
  return {
    connection,
    values: [
      [
        connection,
        AsyncResult.success(Option.some({ httpBaseUrl: "http://environment.test" } as never)),
      ],
      ...Object.entries(addresses).map(
        ([file, relativeUrl]) =>
          [
            assetEnvironment.createUrl({
              environmentId,
              input: {
                resource: {
                  _tag: "harness-test-picture",
                  ticket: test.ticket,
                  run: test.run,
                  file,
                },
              },
            }),
            relativeUrl === null
              ? AsyncResult.failure<AssetCreateUrlResult, Error>(Cause.fail(new Error("gone")))
              : AsyncResult.success({ relativeUrl, expiresAt: Number.MAX_SAFE_INTEGER }),
          ] as const,
      ),
    ] as ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]>,
  };
};

/** Holds the pictures of a test, and what else a screen reads. */
export function testPictureRegistry(
  test: Pick<HarnessTest, "ticket" | "run">,
  addresses: Readonly<Record<string, string | null>>,
) {
  const { connection, values } = pictureSeeds(TEST_COMPUTER, test, addresses);
  const registry = AtomRegistry.make({
    initialValues: values.map(([atom, value]) =>
      Atom.initialValue(atom, value, { skipInitialRun: true }),
    ),
  });
  // Its value goes away while nothing reads it, and only a drawn picture does.
  registry.mount(connection);
  return Object.assign(registry, { [Symbol.dispose]: () => registry.dispose() });
}

/** Mac A and Mac B, with what Mac B answers about a live check and its pictures. */
export function liveCheckRegistry(
  known: Parameters<typeof knownComputers>[0],
  check: HarnessTest,
  answer: AsyncResult.AsyncResult<HarnessTest, Error>,
  addresses: Readonly<Record<string, string | null>>,
) {
  const input = { ticket: check.ticket, run: check.run };
  const registry = knownComputers(known, [
    ...pictureSeeds(MAC_B, check, addresses).values,
    [testQuery({ environmentId: MAC_B, input }), answer],
  ]);
  return Object.assign(registry, { [Symbol.dispose]: () => registry.dispose() });
}
