import type { BarPart, followedTests } from "@t3tools/client-runtime/harness/widget-facts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { makeGoneComputers } from "./useWidgetPublisher";

/** The owner's choice in Settings; null until it is read. One that can't be read allows nothing. */
export const mayShowActivities = (
  preferences: AsyncResult.AsyncResult<{ readonly liveActivitiesEnabled?: boolean }, unknown>,
): boolean | null =>
  AsyncResult.isInitial(preferences)
    ? null
    : AsyncResult.isSuccess(preferences) && preferences.value.liveActivitiesEnabled !== false;

/** What one test gives the lock screen and the Dynamic Island. */
export interface TestActivityProps {
  readonly code: string;
  readonly words: string;
  readonly beside: string;
  readonly asOf: string;
  readonly progress: string;
  readonly tone: Exclude<BarPart, "open">;
  readonly bar: ReadonlyArray<BarPart>;
  /** Whether the phone shows light colours. */
  readonly light: boolean;
}

interface Activity {
  readonly update: (props: TestActivityProps, staleDate: Date) => Promise<void>;
  readonly end: (when: "immediate") => Promise<void>;
}

/**
 * Keeps one live activity for each followed test. While the app is not in front it only ends them
 * when they are switched off: iOS starts none for an app at the back.
 */
export function makeTestActivities(kit: {
  /** Those that iOS still shows, also of an earlier start of the app. */
  readonly running: () => ReadonlyArray<Pick<Activity, "end">>;
  readonly start: (props: TestActivityProps, url: string, staleDate: Date) => Activity;
  readonly failed: (error: unknown) => void;
}) {
  /** Null until the ones of an earlier start are gone: nothing says which test they showed. */
  let held: Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly activity: Activity | null;
      content: string;
    }
  > | null = null;
  const isGone = makeGoneComputers();
  const settle = (done: Promise<void>) => void done.catch(kit.failed);
  const attempt = <A>(run: () => A): A | null => {
    try {
      return run();
    } catch (error) {
      kit.failed(error);
      return null;
    }
  };

  return (
    news: {
      /** The app is in front. */
      readonly active: boolean;
      /** What the owner chose in Settings; null until that is read. */
      readonly allowed: boolean | null;
      readonly computers: ReadonlyArray<EnvironmentId>;
      /** Null while there being no test proves nothing yet. */
      readonly followed: ReturnType<typeof followedTests> | null;
    },
    light: boolean,
    urlOf: (test: ReturnType<typeof followedTests>[number]) => string,
  ): void => {
    if (!news.active && news.allowed !== false) return;
    const gone = isGone(news.computers);
    const followed = news.allowed === false ? [] : news.allowed === null ? null : news.followed;
    if (followed === null && !gone) return;
    if (held === null) {
      for (const activity of attempt(kit.running) ?? []) settle(activity.end("immediate"));
      held = new Map();
    }
    const now = held;
    for (const [key, { activity, environmentId }] of now) {
      const stays =
        followed === null
          ? news.computers.includes(environmentId)
          : followed.some((test) => test.key === key);
      if (stays) continue;
      now.delete(key);
      if (activity !== null) settle(activity.end("immediate"));
    }
    for (const test of followed ?? []) {
      const { facts } = test;
      const props: TestActivityProps = {
        code: facts.code,
        words: facts.words,
        beside: facts.beside,
        asOf: facts.asOf,
        progress: facts.progress ?? "",
        tone: facts.tone ?? "now",
        bar: facts.bar ?? [],
        light,
      };
      const oldAt = new Date(test.oldAt);
      const content = JSON.stringify([props, test.oldAt]);
      const known = now.get(test.key);
      if (known === undefined) {
        // One that iOS refused, or that the owner took away, is not started again.
        const activity = attempt(() => kit.start(props, urlOf(test), oldAt));
        now.set(test.key, { environmentId: test.environmentId, activity, content });
      } else if (known.content !== content) {
        known.content = content;
        if (known.activity !== null) settle(known.activity.update(props, oldAt));
      }
    }
  };
}
