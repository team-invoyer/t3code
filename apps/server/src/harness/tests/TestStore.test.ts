import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  HARNESS_TEST_CHECKS_MAX,
  HARNESS_TEST_PICTURES_MAX,
  HARNESS_TESTS_MAX,
} from "@t3tools/contracts/harnessTests";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { temporaryHome, testHome } from "../accounts/testHome.testkit.ts";
import { layer, makeTestStore, type StoredTest, TestStore } from "./TestStore.ts";
import { RUN, testRecord, testsFolder, writeRecord } from "./testRecord.testkit.ts";

const home = temporaryHome.pipe(Layer.provideMerge(NodeServices.layer));
const AT = { ticket: "ABC-160", run: RUN };

/** A store that hears of changes only through `saw`. */
const quietStore = Effect.gen(function* () {
  yield* testHome;
  const events = yield* Queue.unbounded<void>();
  const store = yield* makeTestStore(yield* testsFolder, Stream.fromQueue(events));
  return { store, saw: Queue.offer(events, undefined) };
});

const states = (tests: ReadonlyArray<StoredTest>) =>
  tests.map(({ ticket, run, state }) => `${ticket} ${run} ${state}`);

describe("reading a test's record", () => {
  it.effect("gives the record as it was written", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      yield* writeRecord(testRecord());
      const test = yield* store.read(AT);
      assert.isNotNull(test);
      assert.strictEqual(test.state, "ready");
      assert.strictEqual(test.updatedAt, "2026-12-22T09:14:00.000Z");
      const { ticket, run } = AT;
      assert.deepStrictEqual(
        { ...test.record, version: 1, ticket, run, state: test.state, updatedAt: test.updatedAt },
        {
          ...testRecord(),
          startedAt: "2026-12-22T09:00:00.000Z",
          readyAt: "2026-12-22T09:14:00.000Z",
          updatedAt: "2026-12-22T09:14:00.000Z",
        } as never,
      );
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("shows a test that has only just begun, with what is not known yet empty", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      yield* writeRecord({
        version: 1,
        ticket: "ABC-160",
        run: RUN,
        title: "Hide one brand",
        state: "testing",
        startedAt: "2026-12-22T09:00:00Z",
        updatedAt: "2026-12-22T09:00:00Z",
        checks: [{ n: 1, title: "The menu", state: "waiting" }],
      });
      const record = (yield* store.read(AT))?.record;
      assert.deepInclude(record, {
        readyAt: null,
        minutes: null,
        commit: null,
        pictures: [],
        ask: [],
        address: null,
        live: null,
      });
      assert.isNull(record?.security);
      // What the script did not say must not make a second OK unnecessary.
      assert.isTrue(record?.risky);
      assert.deepStrictEqual(record?.checks, [
        { n: 1, title: "The menu", state: "waiting", note: null, picture: null, tries: 0 },
      ]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("shows only the ticket and the state of a record of a newer version", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      yield* writeRecord(testRecord({ version: 2, state: "live" }));
      assert.deepInclude(yield* store.read(AT), { ticket: "ABC-160", state: "live", record: null });
      yield* writeRecord(testRecord({ version: 2, state: "somewhere" }));
      assert.deepInclude(yield* store.read(AT), { state: null, record: null });
      yield* writeRecord(testRecord({ state: "somewhere" }));
      assert.deepInclude(yield* store.read(AT), { state: null, record: null });
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect.each([
    ["half written", JSON.stringify(testRecord()).slice(0, 300)],
    ["empty", ""],
    ["no record", "[]"],
    ["without a version", testRecord({ version: undefined })],
    ["another ticket's", testRecord({ ticket: "ABC-161" })],
    ["another run's", testRecord({ run: "ffffffff" })],
    ["huge", testRecord({ title: "x".repeat(1_100_000) })],
  ] as const)("does not take a file that is %s for a test", ([, written]) =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      yield* writeRecord(written);
      yield* writeRecord(testRecord({ ticket: "ABC-7" }), { ticket: "ABC-7" });
      assert.isNull(yield* store.read(AT));
      assert.deepStrictEqual(states(yield* store.newest), [`ABC-7 ${RUN} ready`]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect(
    "leaves the record of a live check out of the ticket's tests, and gives it by its run",
    () =>
      Effect.gen(function* () {
        const { store } = yield* quietStore;
        const later = { liveCheck: true, state: "testing", startedAt: "2026-12-23T09:00:00Z" };
        yield* writeRecord(testRecord({ ...later, run: "11111111" }), { run: "11111111" });
        assert.deepStrictEqual(yield* store.refresh, []);
        const folder = yield* writeRecord(testRecord());
        assert.deepStrictEqual(
          (yield* store.refresh).map(({ run }) => run),
          [RUN],
          "the newer one is no test of the ticket",
        );
        const at = { ticket: "ABC-160", run: "11111111" };
        assert.isTrue((yield* store.read(at))?.liveCheck);
        assert.isFalse((yield* store.read(AT))?.liveCheck);
        const fileSystem = yield* FileSystem.FileSystem;
        const picture = `${folder.replace(RUN, "11111111")}/menu.png`;
        yield* fileSystem.writeFileString(picture, "png");
        assert.strictEqual(
          yield* store.picture({ ...at, file: "menu.png" }),
          yield* fileSystem.realPath(picture),
        );
      }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("does not lose a test in the moment its record is written again", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      yield* writeRecord(testRecord());
      const writes = yield* Effect.forkScoped(
        writeRecord(testRecord()).pipe(Effect.repeat({ times: 300 })),
      );
      let lost = 0;
      while (writes.pollUnsafe() === undefined) {
        if ((yield* store.read(AT)) === null) lost += 1;
      }
      assert.strictEqual(lost, 0);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("follows no link, neither the file nor its folder", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { store } = yield* quietStore;
      const folder = yield* writeRecord(testRecord());
      const away = path.join(yield* testHome, "away");
      yield* fileSystem.rename(folder, away);
      yield* fileSystem.symlink(away, folder);
      assert.isNull(yield* store.read(AT));
      yield* fileSystem.remove(folder);
      yield* fileSystem.makeDirectory(folder);
      yield* fileSystem.symlink(path.join(away, "result.json"), path.join(folder, "result.json"));
      assert.isNull(yield* store.read(AT));
      assert.deepStrictEqual(yield* store.newest, []);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("keeps what it hands on within bounds, and drops what is no picture or address", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      const many = <A>(entry: A) => Array.from({ length: 250 }, () => entry);
      yield* writeRecord(
        testRecord({
          checks: many({ n: 1, title: "x".repeat(3000), state: "passed", picture: "../../x.png" }),
          pictures: [
            { file: "../../secret.png", caption: "away" },
            { file: "/etc/hosts.png", caption: "absolute" },
            { file: "page.html", caption: "no picture" },
            { file: ".hidden.png", caption: "hidden" },
            ...many({ file: "menu.PNG", caption: "menu", side: "left" }),
          ],
          decided: many("yes"),
          ask: many({ do: "Open", see: "It opens" }),
          address: { url: "javascript:alert(1)", account: "x" },
          pullRequest: { number: 42, url: "file:///etc/hosts" },
          simulator: { platform: "ios", device: "--help", name: "iPhone", app: "com.example.app" },
          commit: "main",
          tree: "HEAD^{tree}",
          minutes: -3,
          faultsFixed: "many",
        }),
      );
      const record = (yield* store.read(AT))!.record!;
      assert.lengthOf(record.checks, HARNESS_TEST_CHECKS_MAX);
      assert.lengthOf(record.checks[0]!.title, 2000);
      assert.isNull(record.checks[0]!.picture);
      assert.lengthOf(record.pictures, HARNESS_TEST_PICTURES_MAX);
      assert.deepStrictEqual(record.pictures[0], {
        file: "menu.PNG",
        caption: "menu",
        pair: null,
        side: null,
      });
      assert.lengthOf(record.decided, 5);
      assert.lengthOf(record.ask, 5);
      assert.deepInclude(record, {
        address: null,
        simulator: null,
        commit: null,
        tree: null,
        minutes: null,
        faultsFixed: 0,
      });
      assert.deepStrictEqual(record.pullRequest, { number: 42, url: null });
      // A part of a hash fits more than one content.
      for (const [length, isWhole] of [
        [12, false],
        [39, false],
        [40, true],
        [41, false],
        [64, true],
      ] as const) {
        const hash = "a".repeat(length);
        yield* writeRecord(testRecord({ commit: hash, tree: hash }));
        const { commit, tree } = (yield* store.read(AT))!.record!;
        assert.deepStrictEqual([commit, tree], isWhole ? [hash, hash] : [null, null], `${length}`);
      }
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("hides what looks like a token, and a sign-in inside the address", () =>
    Effect.gen(function* () {
      const token = `ghp_${"a1".repeat(18)}`;
      const { store } = yield* quietStore;
      yield* writeRecord(
        testRecord({
          title: `Uses ${token}`,
          goesLive: `With ${token}`,
          checks: [{ n: 1, title: "x", state: "passed", note: token }],
          address: { url: "https://sam:hunter2@mac-a.example.ts.net/lv", account: token },
          liveJob: { steps: [`deploy ${token}`], checks: [], needs: "signIn" },
        }),
      );
      const { record } = (yield* store.read(AT))!;
      assert.notInclude(JSON.stringify(record), token);
      assert.strictEqual(record!.address!.url, "https://mac-a.example.ts.net/lv");
      assert.deepStrictEqual(record!.liveJob!.needs, ["signIn"]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );
});

describe("the pictures of a test", () => {
  it.effect("are only those its record names, in its own folder and of a normal size", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { store } = yield* quietStore;
      const folder = yield* writeRecord(
        testRecord({
          pictures: ["menu-now.png", "linked.png", "large.png", "gone.png"].map((file) => ({
            file,
            caption: file,
          })),
        }),
      );
      const put = (name: string, bytes = 4) =>
        fileSystem.writeFile(path.join(folder, name), new Uint8Array(bytes));
      for (const name of ["menu.png", "menu-now.png", "unnamed.png"]) yield* put(name);
      yield* put("large.png", 5 * 1024 * 1024 + 1);
      const secret = path.join(yield* testHome, "secret.png");
      yield* fileSystem.writeFile(secret, new Uint8Array(4));
      yield* fileSystem.symlink(secret, path.join(folder, "linked.png"));

      const served = Effect.fnUntraced(function* (file: string) {
        const at = yield* store.picture({ ...AT, file });
        return at === null ? null : path.basename(at);
      });
      assert.strictEqual(yield* served("menu-now.png"), "menu-now.png");
      assert.strictEqual(yield* served("menu.png"), "menu.png", "named by a check");
      for (const name of ["unnamed.png", "linked.png", "large.png", "gone.png", "result.json"]) {
        assert.isNull(yield* served(name), name);
      }
      assert.isNull(yield* store.picture({ ticket: "ABC-7", run: RUN, file: "menu.png" }));
    }).pipe(Effect.scoped, Effect.provide(home)),
  );
});

describe("the list of tests", () => {
  it.effect(
    "has each ticket's newest test, the last changed first, and not all there ever were",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { store } = yield* quietStore;
        const write = (ticket: string, run: string, startedAt: string, updatedAt = startedAt) =>
          writeRecord(testRecord({ ticket, run, startedAt, updatedAt }), { ticket, run });
        // The older run was written last: its live check came in late.
        yield* write("ABC-160", "00000001", "2026-12-20T09:00:00Z", "2026-12-23T09:00:00Z");
        yield* write("ABC-160", "00000002", "2026-12-21T09:00:00Z");
        yield* write("ABC-160-2", "00000003", "2026-12-22T09:00:00Z");
        const root = yield* testsFolder;
        yield* fileSystem.makeDirectory(path.join(root, "notes", "00000004"), { recursive: true });
        yield* fileSystem.writeFileString(path.join(root, "ABC-9"), "a file");
        assert.deepStrictEqual(states(yield* store.newest), [
          "ABC-160-2 00000003 ready",
          "ABC-160 00000002 ready",
        ]);
        yield* Effect.forEach(
          Array.from({ length: HARNESS_TESTS_MAX }, (_, at) => at + 1),
          (at) => write(`MANY-${at}`, RUN, "2026-12-23T09:00:00Z"),
          { concurrency: 8, discard: true },
        );
        const { newest } = (yield* quietStore).store;
        assert.lengthOf(yield* newest, HARNESS_TESTS_MAX);
        assert.notInclude(states(yield* newest).join(), "ABC-160");
      }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("looks again only at each ticket's newest one", () =>
    Effect.gen(function* () {
      yield* testHome;
      const real = yield* FileSystem.FileSystem;
      const looked: Array<string> = [];
      const store = yield* makeTestStore(yield* testsFolder, Stream.never).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...real,
          lstat: (file) => Effect.suspend(() => (looked.push(file), real.lstat(file))),
        }),
      );
      const runs = ["11111111", "22222222", "33333333"];
      for (const [place, run] of runs.entries()) {
        for (const ticket of ["ABC-160", "ABC-7"]) {
          const startedAt = `2026-12-22T1${place}:00:00Z`;
          yield* writeRecord(testRecord({ ticket, run, startedAt }), { ticket, run });
        }
      }
      yield* store.refresh;
      looked.length = 0;
      const last = { run: "33333333", startedAt: "2026-12-22T12:00:00Z", state: "live" };
      yield* writeRecord(testRecord(last), last);
      assert.include(states(yield* store.refresh), "ABC-160 33333333 live");
      assert.lengthOf(looked, 2);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("goes back to the one before, as its file is by now, when the newest is gone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { store } = yield* quietStore;
      const write = (run: string, hour: number, over: object = {}) =>
        writeRecord(testRecord({ run, startedAt: `2026-12-22T${hour}:00:00Z`, ...over }), { run });
      const now = Effect.map(store.refresh, states);
      yield* write("11111111", 10);
      const folder = yield* write("22222222", 11);
      assert.deepStrictEqual(yield* now, ["ABC-160 22222222 ready"]);
      yield* write("11111111", 10, { state: "live" });
      assert.deepStrictEqual(yield* now, ["ABC-160 22222222 ready"]);
      yield* fileSystem.remove(folder, { recursive: true });
      assert.deepStrictEqual(yield* now, ["ABC-160 11111111 live"]);
      // One that is written only now, then one that somebody spoils.
      yield* writeRecord("{", { run: "33333333" });
      assert.deepStrictEqual(yield* now, ["ABC-160 11111111 live"]);
      yield* write("33333333", 12);
      assert.deepStrictEqual(yield* now, ["ABC-160 33333333 ready"]);
      yield* writeRecord("{", { run: "33333333" });
      assert.deepStrictEqual(yield* now, ["ABC-160 11111111 live"]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("says that there is no test while the folder does not exist", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      assert.deepStrictEqual(yield* store.newest, []);
      assert.isNull(yield* store.read(AT));
      const fileSystem = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fileSystem.exists(yield* testsFolder), "the folder is the script's");
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("tells what changed, once", () =>
    Effect.gen(function* () {
      const { store, saw } = yield* quietStore;
      const told = yield* store.changes.pipe(Stream.map(states), Stream.toQueue({ capacity: 9 }));
      assert.deepStrictEqual(yield* Queue.take(told), []);
      yield* writeRecord(testRecord());
      yield* saw;
      assert.deepStrictEqual(yield* Queue.take(told), [`ABC-160 ${RUN} ready`]);
      yield* store.refresh;
      yield* writeRecord(testRecord({ state: "live" }));
      yield* saw;
      assert.deepStrictEqual(yield* Queue.take(told), [`ABC-160 ${RUN} live`]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("needs no event for who begins to look, or opens a record that was written since", () =>
    Effect.gen(function* () {
      yield* testHome;
      const store = yield* makeTestStore(yield* testsFolder, Stream.never);
      yield* writeRecord(testRecord());
      assert.deepStrictEqual(states(yield* store.newest), [`ABC-160 ${RUN} ready`]);
      yield* writeRecord(testRecord({ state: "accepted" }));
      const told = yield* store.changes.pipe(Stream.map(states), Stream.toQueue({ capacity: 9 }));
      assert.deepStrictEqual(yield* Queue.take(told), [`ABC-160 ${RUN} accepted`]);
      // The page and the list would name two records, and offer no answer to either.
      yield* writeRecord(testRecord({ state: "live" }));
      assert.strictEqual((yield* store.read(AT))?.state, "live");
      assert.deepStrictEqual(yield* Queue.take(told), [`ABC-160 ${RUN} live`]);
      const next = { run: "22222222", startedAt: "2026-12-23T09:00:00Z" };
      yield* writeRecord(testRecord(next), next);
      yield* store.read({ ...AT, run: next.run });
      assert.deepStrictEqual(yield* Queue.take(told), ["ABC-160 22222222 ready"]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.effect("reads a running test again by itself, while somebody looks", () =>
    Effect.gen(function* () {
      const { store } = yield* quietStore;
      yield* writeRecord(testRecord({ state: "testing" }));
      const told = yield* store.changes.pipe(Stream.map(states), Stream.toQueue({ capacity: 9 }));
      assert.deepStrictEqual(yield* Queue.take(told), [`ABC-160 ${RUN} testing`]);
      yield* writeRecord(testRecord({ state: "ready" }));
      const passing = TestClock.adjust("5 seconds").pipe(Effect.forever);
      const next = yield* Effect.raceFirst(Queue.take(told), passing);
      assert.deepStrictEqual(next, [`ABC-160 ${RUN} ready`]);
    }).pipe(Effect.scoped, Effect.provide(home)),
  );

  it.live("sees a test that starts in a folder that did not exist", () =>
    Effect.gen(function* () {
      yield* testHome;
      const context = yield* Layer.build(layer);
      const seen = yield* Deferred.make<void>();
      const store = yield* Effect.provide(Effect.service(TestStore), context);
      yield* store.changes.pipe(
        Stream.runForEach((tests) =>
          tests.length > 0 ? Deferred.done(seen, Exit.void) : Effect.void,
        ),
        Effect.forkScoped,
      );
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fileSystem.makeDirectory(path.dirname(yield* testsFolder), { recursive: true });
      yield* writeRecord(testRecord());
      yield* Deferred.await(seen).pipe(Effect.timeout("20 seconds"));
    }).pipe(Effect.scoped, Effect.provide(home)),
  );
});
