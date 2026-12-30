import { useEffect, useEffectEvent, useRef } from "react";

import {
  emptyTimelines,
  type WidgetLinks,
  type WidgetNews,
  type WidgetTimelines,
  widgetTimelines,
} from "./widgetTimelines";

/** Unchanged news is told again this often, or it would read as old beside an open app. */
export const WIDGET_RENEW_MS = 5 * 60_000;

/**
 * Tells the widgets what the app knows: at every change, now and then while the app is in front,
 * and once more when it goes to the back.
 */
export function useWidgetPublisher(input: {
  /** Null while nobody said what waits: the widgets keep what they show. */
  readonly news: WidgetNews | "noComputers" | null;
  readonly active: boolean;
  readonly links: WidgetLinks;
  readonly formatTime: Parameters<typeof widgetTimelines>[3];
  readonly resolve: Parameters<typeof widgetTimelines>[4];
  readonly publish: (timelines: WidgetTimelines) => void;
}): void {
  const { news, active, formatTime, resolve } = input;
  const told = useRef<string | null>(null);
  const tell = useEffectEvent((again: boolean) => {
    if (news === null) return;
    const now = Date.now();
    const timelines =
      news === "noComputers"
        ? emptyTimelines(now)
        : widgetTimelines(news, now, input.links, formatTime, resolve);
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
    [news, formatTime, resolve],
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
