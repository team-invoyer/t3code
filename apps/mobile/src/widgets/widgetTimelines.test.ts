import { keyOf } from "@t3tools/client-runtime/harness/next-steps";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import {
  type ClaudeUsageData,
  type LockScreenData,
  type NextStepsData,
  type WidgetEntries,
  type WidgetNews,
  widgetTimelines,
} from "./widgetTimelines";

const HOME = EnvironmentId.make("env-a");
const CHAT = ThreadId.make("chat-1");
// 23:50 on the clock of whoever runs this.
const TOLD_AT = new Date(2026, 11, 29, 23, 50).getTime();
const SECRET = "Acme";

const news = (rest: Partial<WidgetNews> = {}): WidgetNews => ({
  answered: true,
  shells: [
    {
      id: CHAT,
      environmentId: HOME,
      title: `ABC-160 ${SECRET}`,
      createdAt: "2026-12-22T09:00:00.000Z",
      archivedAt: null,
      runtime: null,
      latestRun: null,
      pendingBackgroundTasks: [],
      lineage: { rootThreadId: CHAT, parentThreadId: null, relationshipToParent: null },
      source: { creationSource: "web" },
    } as unknown as EnvironmentThreadShell,
  ],
  steps: new Map([
    [
      keyOf({ environmentId: HOME, id: CHAT }),
      {
        threadId: CHAT,
        since: "2026-12-22T09:00:00.000Z",
        asideUntil: null,
        step: { kind: "ask", ask: SECRET, recap: SECRET, actions: [SECRET], canMerge: false },
      },
    ],
  ]),
  computers: [{ environmentId: HOME, name: SECRET, answer: "told" }],
  tests: [],
  accounts: [{ computer: { environmentId: HOME, name: SECRET }, accounts: [] }],
  ...rest,
});
const timelines = (rest?: Partial<WidgetNews>) =>
  widgetTimelines(
    news(rest),
    TOLD_AT,
    {
      waiting: "app://waiting",
      accounts: "app://accounts",
      chat: ({ environmentId, threadId }) => `app://threads/${environmentId}/${threadId}`,
      test: ({ environmentId, ticket, threadId }) =>
        `app://tests/${environmentId}/${ticket} else ${threadId}`,
    },
    (iso, nowMs) =>
      new Date(iso).getDate() === new Date(nowMs).getDate() ? "23:50" : "29.12. 23:50",
    mSource,
  );
const read = <Data>(entries: WidgetEntries | null) =>
  entries!.map(({ props }) => JSON.parse(props.data!) as Data);

describe("what the widgets are given", () => {
  it("goes old by itself, and says the day once that is over", () => {
    const { NextSteps } = timelines();
    expect(NextSteps.map(({ date }) => date)).toEqual([
      new Date(2026, 11, 29, 23, 50),
      new Date(2026, 11, 30, 0, 5),
      new Date(2026, 11, 31, 0, 0),
    ]);
    expect(read<NextStepsData>(NextSteps).map(({ note }) => note)).toEqual([
      null,
      "as of 29.12. 23:50",
      "as of 29.12. 23:50",
    ]);
  });

  it("opens the chat of a row, Waiting for the count, and the accounts for their usage", () => {
    const { LockScreen, NextSteps, ClaudeUsage } = timelines();
    expect(read<NextStepsData>(NextSteps)[0]).toMatchObject({
      url: "app://waiting",
      rows: [{ code: "ABC-160", url: "app://threads/env-a/chat-1" }],
    });
    expect(read<LockScreenData>(LockScreen)[0]?.url).toBe("app://waiting");
    expect(read<ClaudeUsageData>(ClaudeUsage)[0]?.url).toBe("app://accounts");
  });

  it("opens the test that a row speaks of, or its chat once there is none", () => {
    const { NextSteps } = timelines({
      tests: [
        {
          environmentId: HOME,
          test: {
            ticket: "ABC-160",
            state: "ready",
            question: { kind: "test-ok", threadId: CHAT },
            record: { checks: [], minutes: 2 },
          } as unknown as HarnessTestRow,
        },
      ],
    });
    expect(read<NextStepsData>(NextSteps)[0]?.rows).toMatchObject([
      { words: "Your check", url: "app://tests/env-a/ABC-160 else chat-1" },
    ]);
  });

  it("has nothing for the lock screen that names a title, a question or a computer", () => {
    const { LockScreen, NextSteps } = timelines({
      accounts: [
        {
          computer: { environmentId: HOME, name: SECRET },
          accounts: [
            {
              id: SECRET,
              label: SECRET,
              meter: { fiveHour: null, sevenDay: null, status: "usable", updatedAt: null },
            } as unknown as HarnessAccountView,
          ],
        },
      ],
    });
    // The home screen's large widget does show the title.
    expect(JSON.stringify(NextSteps)).toContain(SECRET);
    expect(JSON.stringify(LockScreen)).toContain("ABC-160");
    expect(JSON.stringify(LockScreen)).not.toContain(SECRET);
  });

  it("leaves the usage as it is until every computer was asked", () => {
    expect(timelines({ accounts: null }).ClaudeUsage).toBeNull();
  });
});
