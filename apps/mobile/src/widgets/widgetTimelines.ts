import {
  type HomeFacts,
  type HomeRow,
  type LockedFacts,
  type UsageFacts,
  WIDGET_NEWS_OLD_MS,
  widgetFacts,
  type WidgetInput,
} from "@t3tools/client-runtime/harness/widget-facts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { TestLink } from "../features/harness/testRoute";
import type { MessageResolver } from "../i18n/messages";

/** What the app knows now; `accounts` is null until every connected computer was asked. */
export type WidgetNews = Omit<WidgetInput, "toldAt" | "at" | "accounts"> & {
  readonly accounts: WidgetInput["accounts"] | null;
  /** Whether at least one computer said what waits now. */
  readonly answered: boolean;
};

export interface WidgetLinks {
  readonly waiting: string;
  readonly accounts: string;
  readonly chat: (chat: ScopedThreadRef) => string;
  readonly test: (test: TestLink) => string;
}

export type LockScreenData = LockedFacts & { readonly url: string };
export type NextStepsData = Omit<HomeFacts, "rows"> & {
  readonly url: string;
  readonly rows: ReadonlyArray<Omit<HomeRow, "chat" | "test"> & { readonly url: string }>;
};
export type ClaudeUsageData = UsageFacts & { readonly url: string };

/** JSON: the system's store for widgets takes no null. Absent while nothing was ever told. */
export interface WidgetProps {
  data?: string;
}
export type WidgetEntries = Array<{ date: Date; props: WidgetProps }>;

export interface WidgetTimelines {
  readonly LockScreen: WidgetEntries;
  readonly NextSteps: WidgetEntries;
  /** Null leaves what is shown. */
  readonly ClaudeUsage: WidgetEntries | null;
}

/** The widgets as they are before the app was ever opened. */
export const emptyTimelines = (now: number): WidgetTimelines => {
  const entries = () => [{ date: new Date(now), props: {} }];
  return { LockScreen: entries(), NextSteps: entries(), ClaudeUsage: entries() };
};

/** What the widgets show from now on without the app: the news, that it is old, and its day. */
export function widgetTimelines(
  news: WidgetNews,
  toldAt: number,
  links: WidgetLinks,
  formatTime: (iso: string, nowMs: number) => string,
  resolve: MessageResolver,
): WidgetTimelines {
  const old = toldAt + WIDGET_NEWS_OLD_MS;
  const nextDay = new Date(old);
  nextDay.setHours(24, 0, 0, 0);
  const shown = [toldAt, old, nextDay.getTime()].map((at) => ({
    at,
    facts: widgetFacts({ ...news, accounts: news.accounts ?? [], toldAt, at }, formatTime, resolve),
  }));
  const entries = (data: (facts: (typeof shown)[number]["facts"]) => object): WidgetEntries =>
    shown.map(({ at, facts }) => ({
      date: new Date(at),
      props: { data: JSON.stringify(data(facts)) },
    }));
  return {
    LockScreen: entries(({ locked }): LockScreenData => ({ ...locked, url: links.waiting })),
    NextSteps: entries(({ home }): NextStepsData => ({
      ...home,
      url: links.waiting,
      rows: home.rows.map(({ chat, test, ...row }) => ({
        ...row,
        url: test === null ? links.chat(chat) : links.test({ ...chat, ticket: test }),
      })),
    })),
    ClaudeUsage:
      news.accounts === null
        ? null
        : entries(({ usage }): ClaudeUsageData => ({ ...usage, url: links.accounts })),
  };
}
