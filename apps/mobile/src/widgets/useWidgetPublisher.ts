import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  emptyTimelines,
  type WidgetLinks,
  type WidgetNews,
  type WidgetTimelines,
  widgetTimelines,
} from "./widgetTimelines";

/** Unchanged news is told again this often, or it would read as old beside an open app. */
export const WIDGET_RENEW_MS = 5 * 60_000;

/** Whether a computer went from the app since the last look. */
export function makeGoneComputers() {
  let known: ReadonlyArray<EnvironmentId> = [];
  return (computers: ReadonlyArray<EnvironmentId>): boolean => {
    const gone = known.some((environmentId) => !computers.includes(environmentId));
    known = computers;
    return gone;
  };
}

/**
 * Tells the widgets what the app knows: at every change, now and then while the app is in front,
 * and once more when it goes to the back.
 */
export function useWidgetPublisher(input: {
  /** The widgets keep what they show while nobody said what waits, until a computer goes. */
  readonly news: WidgetNews | "noComputers" | null;
  readonly computers: ReadonlyArray<EnvironmentId>;
  readonly active: boolean;
  readonly links: WidgetLinks;
  readonly formatTime: Parameters<typeof widgetTimelines>[3];
  readonly resolve: Parameters<typeof widgetTimelines>[4];
  readonly publish: (timelines: WidgetTimelines) => void;
}): void {
  const { news, computers, active, formatTime, resolve } = input;
  const told = useRef<string | null>(null);
  const [isGone] = useState(makeGoneComputers);
  /** The widgets still show what a removed computer told. */
  const outdated = useRef(false);
  const tell = useEffectEvent((again: boolean) => {
    if (isGone(computers)) outdated.current = true;
    const isAnswer = news === "noComputers" || news?.answered === true;
    if (!isAnswer && !outdated.current) return;
    const now = Date.now();
    const empty = emptyTimelines(now);
    const known =
      news === null || news === "noComputers"
        ? empty
        : widgetTimelines(news, now, input.links, formatTime, resolve);
    const timelines = outdated.current
      ? { ...known, ClaudeUsage: known.ClaudeUsage ?? empty.ClaudeUsage }
      : known;
    // Emptied, they still wait for what the other computers have.
    if (news !== null) outdated.current = false;
    // The first entries hold no time, so they differ only when the news does.
    const content = JSON.stringify([
      timelines.LockScreen[0]?.props,
      timelines.NextSteps[0]?.props,
      timelines.ClaudeUsage?.[0]?.props,
    ]);
    if (!again && content === told.current) return;
    told.current = content;
    input.publish(timelines);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the widgets live outside the app; a new language is news too
  useEffect(
    () => tell(false),
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each of these changes what the widgets say
    [news, computers, formatTime, resolve],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the widgets live outside the app and date what they show
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tell(true), WIDGET_RENEW_MS);
    return () => {
      clearInterval(timer);
      tell(true);
    };
  }, [active]);
}
