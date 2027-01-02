import {
  HARNESS_TESTS_MAX,
  type HarnessTest,
  type HarnessTestInput,
  HarnessTestRun,
  HarnessTestTicket,
} from "@t3tools/contracts/harnessTests";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { openMediaFile } from "../../assets/MediaFile.ts";
import { forkParked } from "../../serverActivation.ts";
import { watchDirectoryPath } from "../../watchDirectoryReplacements.ts";
import { type ParsedTest, parseTest } from "./testRecord.ts";

// The tests agents recorded, read from the folder their script writes to. Nothing is written
// there, and nothing is decided by it: it is what the owner sees.

export interface StoredTest extends HarnessTestInput, ParsedTest, Pick<HarnessTest, "revision"> {}

const RECORD_BYTES = 1024 * 1024;
const PICTURE_BYTES = 5 * 1024 * 1024;
/** File events can come late on a Mac: a running test is read again this often for a client. */
const REREAD = "5 seconds";
const SETTLE = "100 millis";
const EPOCH = DateTime.toDateUtc(DateTime.makeUnsafe(0));

const isTicket = Schema.is(HarnessTestTicket);
const isRun = Schema.is(HarnessTestRun);

export class TestStore extends Context.Service<
  TestStore,
  {
    /** Each ticket's newest test, the last changed first. */
    readonly newest: Effect.Effect<ReadonlyArray<StoredTest>>;
    /** The same, with the files as they are now: their events can come late. */
    readonly refresh: Effect.Effect<ReadonlyArray<StoredTest>>;
    /** The tests as their files are now, then after every change. */
    readonly changes: Stream.Stream<ReadonlyArray<StoredTest>>;
    /** One test as its file is now; null when there is none, or none that can be read. */
    readonly read: (at: HarnessTestInput) => Effect.Effect<StoredTest | null>;
    /** Where a picture lies that the test itself names. */
    readonly picture: (
      at: HarnessTestInput & { readonly file: string },
    ) => Effect.Effect<string | null>;
  }
>()("t3/harness/tests/TestStore") {}

/** Whether the ticket was tested once more after this test, by the files as they are now. */
export const hasNewerTest = Effect.fn("TestStore.hasNewerTest")(function* ({
  ticket,
  run,
}: HarnessTestInput) {
  const newest = (yield* (yield* TestStore).refresh).find((test) => test.ticket === ticket);
  return newest !== undefined && newest.run !== run;
});

const isRunning = ({ state }: StoredTest) => state === "testing" || state === "fixing";
const later = (left: string, right: string) => right.localeCompare(left);

export const makeTestStore = Effect.fn("TestStore.make")(function* (
  folder: string,
  /** Says that something in the folder may have changed. */
  events: Stream.Stream<void>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);
  /** What each record said when it was last read, by its path. */
  let known = new Map<string, { readonly revision: string; readonly test: StoredTest | null }>();
  const found = yield* SubscriptionRef.make<ReadonlyArray<StoredTest> | null>(null);

  const root = fileSystem.realPath(folder).pipe(Effect.option);

  /** A record that is written again meanwhile reads as it was before or as it is after. */
  const readAt = Effect.fnUntraced(
    function* (top: string, at: HarnessTestInput) {
      const run = path.join(top, at.ticket, at.run);
      const file = path.join(run, "result.json");
      const info = yield* fileSystem.lstat(file);
      // A link, the file or a folder on the way to it, could lead anywhere.
      if (info.type !== "File" || (yield* fileSystem.realPath(run)) !== run) return null;
      const writtenAt = Option.getOrElse(info.mtime, () => EPOCH);
      const size = Number(info.size);
      const revision = `${Option.getOrElse(info.ino, () => 0)}:${size}:${writtenAt.getTime()}`;
      const before = known.get(file);
      if (before?.revision === revision) return { file, ...before };
      const json = size > RECORD_BYTES ? "" : yield* fileSystem.readFileString(file);
      const parsed = parseTest(json, at, DateTime.formatIso(DateTime.makeUnsafe(writtenAt)));
      if (parsed === null) {
        yield* Effect.logWarning("A test's record can't be read", { ...at, bytes: size });
      }
      return { file, revision, test: parsed === null ? null : { ...at, ...parsed, revision } };
    },
    Effect.orElseSucceed(() => null),
  );

  const entries = (at: string) =>
    fileSystem.readDirectory(at).pipe(Effect.orElseSucceed((): Array<string> => []));

  /**
   * The ticket's newest test, and all that is known of its runs. When one began never changes, so
   * of those read before only the newest is looked at again: a ticket can have hundreds.
   */
  const newestOf = Effect.fnUntraced(function* (top: string, ticket: string) {
    const runs = (yield* entries(path.join(top, ticket))).filter(isRun);
    const read = yield* Effect.forEach(
      runs,
      (run) => {
        const file = path.join(top, ticket, run, "result.json");
        const before = known.get(file);
        return before === undefined || before.test === null
          ? Effect.map(readAt(top, { ticket, run }), (now) => now && { ...now, isNew: true })
          : Effect.succeed({ file, ...before, isNew: false });
      },
      { concurrency: 8 },
    );
    const files = new Map(read.flatMap((entry) => (entry === null ? [] : [[entry.file, entry]])));
    const begun = [...files.values()]
      .flatMap(({ file, isNew, test }) =>
        test === null || test.liveCheck ? [] : [{ file, isNew, test }],
      )
      .toSorted((left, right) => later(left.test.startedAt, right.test.startedAt));
    for (const { file, isNew, test } of begun) {
      if (isNew) return { files, test };
      const now = yield* readAt(top, test);
      if (now === null) files.delete(file);
      else files.set(file, { ...now, isNew });
      if (now !== null && now.test !== null) return { files, test: now.test };
    }
    return { files, test: null };
  });

  const scan = lock.withPermits(1)(
    Effect.gen(function* () {
      const top = yield* root;
      const tickets = Option.isNone(top) ? [] : (yield* entries(top.value)).filter(isTicket);
      const perTicket = yield* Effect.forEach(
        tickets,
        (ticket) => newestOf(Option.getOrThrow(top), ticket),
        { concurrency: 8 },
      );
      known = new Map(perTicket.flatMap(({ files }) => [...files]));
      const tests = perTicket
        .flatMap(({ test }) => (test === null ? [] : [test]))
        .toSorted((left, right) => later(left.updatedAt, right.updatedAt))
        .slice(0, HARNESS_TESTS_MAX);
      const before = yield* SubscriptionRef.get(found);
      const same =
        before?.length === tests.length && before.every((test, index) => test === tests[index]);
      if (!same) yield* SubscriptionRef.set(found, tests);
      return tests;
    }),
  );

  const newest = SubscriptionRef.get(found).pipe(
    Effect.filterOrElse(
      (tests) => tests !== null,
      () => scan,
    ),
  );

  const read = Effect.fn("TestStore.read")(function* ({ ticket, run }: HarnessTestInput) {
    const top = yield* root;
    if (Option.isNone(top) || !isTicket(ticket) || !isRun(run)) return null;
    const now = yield* readAt(top.value, { ticket, run });
    const heard = yield* SubscriptionRef.get(found);
    // Its page would show another record than the list, and offer no answer to either.
    if (now !== null && heard !== null && known.get(now.file)?.revision !== now.revision) {
      yield* scan;
    }
    return now?.test ?? null;
  });

  const reread = Stream.tick(REREAD).pipe(
    Stream.mapEffect(() =>
      newest.pipe(Effect.flatMap((tests) => (tests.some(isRunning) ? scan : Effect.void))),
    ),
    Stream.drain,
  );

  yield* forkParked(
    Stream.runForEach(events, () => scan).pipe(
      Effect.catchCause((cause) => Effect.logError("Tests are not read any more", cause)),
    ),
  );

  return TestStore.of({
    newest,
    refresh: scan,
    changes: Stream.unwrap(
      scan.pipe(
        Effect.as(
          SubscriptionRef.changes(found).pipe(
            Stream.filter((tests) => tests !== null),
            Stream.merge(reread, { haltStrategy: "left" }),
          ),
        ),
      ),
    ),
    read,
    picture: Effect.fn("TestStore.picture")(function* ({ file, ...at }) {
      const [top, test] = [yield* root, yield* read(at)];
      if (Option.isNone(top) || test === null || test.record === null) return null;
      const { pictures, checks } = test.record;
      const named = [
        ...pictures.map((entry) => entry.file),
        ...checks.map((entry) => entry.picture),
      ];
      if (!named.includes(file)) return null;
      const picture = path.join(top.value, at.ticket, at.run, file);
      return yield* openMediaFile(picture).pipe(
        Effect.map((opened) =>
          opened === null || opened.info.size > PICTURE_BYTES ? null : picture,
        ),
        Effect.scoped,
        Effect.orElseSucceed(() => null),
      );
    }),
  });
});

/** Every change below `folder`, also when it comes to exist only later. */
const folderEvents = (folder: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const watchFolder = Stream.unwrap(
      Effect.gen(function* () {
        const watching = yield* Deferred.make<void>();
        const onReady = () => Deferred.doneUnsafe(watching, Exit.void);
        return Stream.merge(
          fileSystem.watch(folder, { onReady, recursive: true }).pipe(Stream.as(undefined)),
          // What was written before the watch stood.
          Stream.fromEffect(Deferred.await(watching)),
          { haltStrategy: "left" },
        );
      }),
    ).pipe(
      Stream.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Stream.empty
          : Stream.fromEffectDrain(Effect.logDebug("The folder of tests is not watched", cause)),
      ),
    );
    return watchDirectoryPath(folder, watchFolder, Effect.succeed(false)).pipe(
      Stream.debounce(SETTLE),
      Stream.provideService(FileSystem.FileSystem, fileSystem),
      Stream.provideService(Path.Path, yield* Path.Path),
    );
  });

export const layer = Layer.effect(
  TestStore,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const folder = path.join(yield* HostProcess.HomeDirectory, ".claude", "test-results");
    return yield* makeTestStore(folder, yield* folderEvents(folder));
  }),
);
