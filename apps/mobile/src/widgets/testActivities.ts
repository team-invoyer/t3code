import type { BarPart, followedTests } from "@t3tools/client-runtime/harness/widget-facts";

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
 * Keeps one live activity for each followed test. Call it only while the app is in front: iOS
 * starts none for an app at the back.
 */
export function makeTestActivities(kit: {
  /** Those that iOS still shows, also of an earlier start of the app. */
  readonly running: () => ReadonlyArray<Pick<Activity, "end">>;
  readonly start: (props: TestActivityProps, url: string, staleDate: Date) => Activity;
  readonly failed: (error: unknown) => void;
}) {
  /** Null until the ones of an earlier start are gone: nothing says which test they showed. */
  let held: Map<string, { readonly activity: Activity | null; content: string }> | null = null;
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
    followed: ReturnType<typeof followedTests>,
    light: boolean,
    urlOf: (test: ReturnType<typeof followedTests>[number]) => string,
  ): void => {
    if (held === null) {
      for (const activity of attempt(kit.running) ?? []) settle(activity.end("immediate"));
      held = new Map();
    }
    const now = held;
    for (const [key, { activity }] of now) {
      if (followed.some((test) => test.key === key)) continue;
      now.delete(key);
      if (activity !== null) settle(activity.end("immediate"));
    }
    for (const test of followed) {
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
        now.set(test.key, { activity, content });
      } else if (known.content !== content) {
        known.content = content;
        if (known.activity !== null) settle(known.activity.update(props, oldAt));
      }
    }
  };
}
