import { use, useEffect, useRef, type RefObject } from "react";

import { isElementOfAnyWindow, useOwnerWindow } from "../lib/ownerWindow";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { HiddenThreadContext } from "../components/chat/backgroundThread";
import { shouldRedirectInputToComposer } from "../components/chat/composerFocusRedirect";

/** The focused editor handles its own keys, including Enter in a mention menu. */
export function useDictationSubmissionShortcut(input: {
  enabled: boolean;
  /** The composer while it holds a question; under a maximized right panel Enter must not answer it. */
  questionRef?: RefObject<HTMLElement | null> | undefined;
  onKeyDown(event: KeyboardEvent): void;
}) {
  const view = useOwnerWindow();
  // A recording goes on while its chat is hidden, but Enter there must not send it.
  const enabled = input.enabled && !use(HiddenThreadContext);
  const latest = useRef(input);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed inputs to the window keydown listener
  useEffect(() => {
    latest.current = input;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown while dictation owns submission
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      if (latest.current.questionRef?.current?.closest("[inert]")) return;
      const target = event.target;
      if (!isElementOfAnyWindow(target)) return;
      if (
        target !== view.document.body &&
        target !== view.document.documentElement &&
        // Focus parked on the chat itself, such as the timeline, belongs to the composer.
        !shouldRedirectInputToComposer(event)
      )
        return;
      latest.current.onKeyDown(event);
    };
    view.addEventListener("keydown", onKeyDown, true);
    return () => view.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, view]);
}
