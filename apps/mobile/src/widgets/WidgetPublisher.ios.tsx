import { useAtomValue } from "@effect/atom-react";
import * as Linking from "expo-linking";
import { followedTests } from "@t3tools/client-runtime/harness/widget-facts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";
import { useColorScheme } from "react-native";

import { testPath } from "../features/harness/testRoute";
import { useMessageTimeFormatter } from "../features/threads/useMessageTimeFormatter";
import { useAppActive } from "../lib/appState";
import { useNowMinuteMs } from "../lib/clock";
import { activityNewsAtom, environmentIdsAtom, widgetNewsAtom } from "../state/harness";
import { mobilePreferencesAtom } from "../state/preferences";
import { makeTestActivities } from "./testActivities";
import TestProgress from "./TestProgress";
import { useWidgetPublisher } from "./useWidgetPublisher";
import type { WidgetLinks, WidgetTimelines } from "./widgetTimelines";

const links: WidgetLinks = {
  waiting: Linking.createURL("waiting"),
  accounts: Linking.createURL("settings/claude-accounts"),
  // createURL runs encodeURI over its path, which would encode each segment a second time.
  chat: ({ environmentId, threadId }) =>
    `${Linking.createURL("/")}threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
  test: (test) => `${Linking.createURL("/")}${testPath(test)}`,
};

async function publish(timelines: WidgetTimelines) {
  const [{ default: LockScreen }, { default: NextSteps }, { default: ClaudeUsage }] =
    await Promise.all([import("./LockScreen"), import("./NextSteps"), import("./ClaudeUsage")]);
  LockScreen.updateTimeline(timelines.LockScreen);
  NextSteps.updateTimeline(timelines.NextSteps);
  if (timelines.ClaudeUsage !== null) ClaudeUsage.updateTimeline(timelines.ClaudeUsage);
}

function Publisher() {
  useWidgetPublisher({
    news: useAtomValue(widgetNewsAtom),
    computers: useAtomValue(environmentIdsAtom),
    active: useAppActive(),
    links,
    formatTime: useMessageTimeFormatter(),
    resolve: useMessages(),
    publish: (timelines) => {
      publish(timelines).catch((error: unknown) => {
        console.warn("Could not update the widgets", error);
      });
    },
  });
  return null;
}

const showActivities = makeTestActivities({
  running: () => TestProgress.getInstances(),
  start: (props, url, staleDate) => TestProgress.start(props, url, staleDate),
  failed: (error) => console.warn("Could not update the live activity of a test", error),
});

/** Follows the tests on the lock screen and in the Dynamic Island. */
function TestActivities() {
  const resolve = useMessages();
  const formatTime = useMessageTimeFormatter();
  const active = useAppActive();
  const news = useAtomValue(activityNewsAtom);
  const computers = useAtomValue(environmentIdsAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const allowed = AsyncResult.isInitial(preferences)
    ? null
    : AsyncResult.getOrElse(preferences, () => null)?.liveActivitiesEnabled !== false;
  const minute = useNowMinuteMs(active);
  const light = useColorScheme() !== "dark";
  const show = useEffectEvent(() => {
    if (!active) return;
    showActivities(
      {
        allowed,
        computers,
        followed: news && followedTests({ ...news, at: Date.now() }, formatTime, resolve),
      },
      light,
      ({ environmentId, chat, facts }) =>
        links.test({ environmentId, ticket: facts.code, ...chat }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- live activities live outside the app
  useEffect(
    () => show(),
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each of these changes what they show
    [active, news, computers, allowed, minute, light, formatTime, resolve],
  );
  return null;
}

/** Keeps the widgets of the lock screen and the home screen up to date while the app runs. */
export function WidgetPublisher() {
  return (
    <>
      <Publisher />
      <TestActivities />
    </>
  );
}
