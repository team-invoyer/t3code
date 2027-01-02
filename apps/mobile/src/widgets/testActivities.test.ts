import type { followedTests } from "@t3tools/client-runtime/harness/widget-facts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import { makeTestActivities, mayShowActivities, type TestActivityProps } from "./testActivities";

type Followed = ReturnType<typeof followedTests>[number];
const [A, B] = [EnvironmentId.make("env-a"), EnvironmentId.make("env-b")];
const followed = (
  key: string,
  beside = "1 of 2 · 3 min",
  oldAt = 900_000,
  environmentId = A,
): Followed => ({
  key,
  environmentId,
  chat: null,
  oldAt,
  facts: {
    code: key,
    words: "Testing",
    beside,
    asOf: "as of 14:02",
    progress: "1 of 2",
    tone: "now",
    bar: ["now", "open"],
  },
});

function setup(options: { readonly running?: number; readonly refuses?: () => boolean } = {}) {
  const log: string[] = [];
  const failures: unknown[] = [];
  const sync = makeTestActivities({
    running: () =>
      Array.from({ length: options.running ?? 0 }, (_, index) => ({
        end: async () => {
          log.push(`end earlier ${index}`);
        },
      })),
    start: (props: TestActivityProps, url, staleDate) => {
      if (options.refuses?.()) throw new Error("Live activities are off");
      log.push(`start ${props.code} ${url} until ${staleDate.getTime()}`);
      return {
        update: async (next, until) => {
          log.push(`update ${next.code} ${next.beside} until ${until.getTime()}`);
        },
        end: async (when) => {
          log.push(`end ${props.code} ${when}`);
        },
      };
    },
    failed: (error) => failures.push(error),
  });
  const tell = (
    tests: ReadonlyArray<Followed> | null,
    { allowed = true as boolean | null, active = true, computers = [A, B] } = {},
  ) => sync({ active, allowed, computers, followed: tests }, true, ({ key }) => `app://${key}`);
  return {
    tell,
    sync: (...tests: ReadonlyArray<Followed>) => tell(tests),
    said: () => log.splice(0),
    failures,
  };
}

it("starts one for a test, tells it what changed, and ends it with the test", () => {
  const { sync, said } = setup();
  sync(followed("ABC-1"));
  expect(said()).toEqual(["start ABC-1 app://ABC-1 until 900000"]);
  sync(followed("ABC-1"));
  expect(said()).toEqual([]);
  sync(followed("ABC-1", "2 of 2 · 4 min", 960_000), followed("ABC-2"));
  expect(said()).toEqual([
    "update ABC-1 2 of 2 · 4 min until 960000",
    "start ABC-2 app://ABC-2 until 900000",
  ]);
  sync(followed("ABC-2"));
  expect(said()).toEqual(["end ABC-1 immediate"]);
});

it("ends those of an earlier start of the app once, before it starts its own", () => {
  const { sync, said } = setup({ running: 2 });
  sync(followed("ABC-1"));
  expect(said()).toEqual([
    "end earlier 0",
    "end earlier 1",
    "start ABC-1 app://ABC-1 until 900000",
  ]);
  sync();
  expect(said()).toEqual(["end ABC-1 immediate"]);
});

it("does not ask again for one that iOS refused", () => {
  let off = true;
  const { sync, said, failures } = setup({ refuses: () => off });
  sync(followed("ABC-1"));
  off = false;
  sync(followed("ABC-1", "2 of 2 · 4 min"));
  sync();
  expect(said()).toEqual([]);
  expect(failures).toHaveLength(1);
  sync(followed("ABC-2"));
  expect(said()).toEqual(["start ABC-2 app://ABC-2 until 900000"]);
});

it("ends those of a removed computer at once, though nobody says what is tested", () => {
  const { tell, said } = setup();
  tell([followed("ABC-1"), followed("ABC-2", undefined, undefined, B)]);
  said();
  tell(null);
  expect(said()).toEqual([]);
  tell(null, { computers: [B] });
  expect(said()).toEqual(["end ABC-1 immediate"]);
});

it("ends those of an earlier start when a computer goes: one of them may be its own", () => {
  const { tell, said } = setup({ running: 1 });
  tell(null, { computers: [] });
  tell(null);
  expect(said()).toEqual([]);
  tell(null, { computers: [A] });
  expect(said()).toEqual(["end earlier 0"]);
});

it("shows none once the owner switched live activities off, and waits until that is known", () => {
  const { tell, said } = setup({ running: 1 });
  tell([followed("ABC-1")], { allowed: null });
  expect(said()).toEqual([]);
  tell(null, { allowed: false });
  expect(said()).toEqual(["end earlier 0"]);
  tell([followed("ABC-1")]);
  said();
  tell([followed("ABC-1")], { allowed: false });
  expect(said()).toEqual(["end ABC-1 immediate"]);
});

it("ends them also while the app is not in front once they are switched off, and changes nothing else then", () => {
  const { tell, said } = setup();
  tell([followed("ABC-1")]);
  said();
  tell([followed("ABC-1", "2 of 2 · 4 min"), followed("ABC-2")], { active: false });
  expect(said()).toEqual([]);
  tell([followed("ABC-1")], { active: false, allowed: false });
  expect(said()).toEqual(["end ABC-1 immediate"]);
});

it("counts live activities as off while the choice can't be read, and waits for the first read", () => {
  expect(mayShowActivities(AsyncResult.initial())).toBe(null);
  expect(mayShowActivities(AsyncResult.success({}))).toBe(true);
  expect(mayShowActivities(AsyncResult.success({ liveActivitiesEnabled: false }))).toBe(false);
  expect(mayShowActivities(AsyncResult.failure(Cause.fail(new Error("locked"))))).toBe(false);
});
