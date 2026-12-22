import type {
  ChromeMirrorEvent,
  ChromeMirrorFrame,
  ChromeMirrorState,
} from "@t3tools/contracts/harnessChrome";
import { T } from "gt-react";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * Subscribes to the mirror of one Chrome tab; returns the unsubscribe. Each call is one viewer:
 * the server captures only while at least one is subscribed (U22 contract v3).
 */
export type ChromeMirrorSource = (
  tabId: number,
  onEvent: (event: ChromeMirrorEvent) => void,
) => () => void;

/** Null until the `harnessChrome.mirror` stream is wired; the frame then says "connecting". */
export const ChromeMirrorSourceContext = createContext<ChromeMirrorSource | null>(null);

type MirrorStatus = "connecting" | "live" | ChromeMirrorState["state"];

export interface ChromeMirrorView {
  readonly status: MirrorStatus;
  /** The last frame stays on screen while paused, dimmed. */
  readonly frame: ChromeMirrorFrame | null;
}

const CONNECTING: ChromeMirrorView = { status: "connecting", frame: null };

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const documentVisible = () => document.visibilityState === "visible";

/** Frames flow only while this is mounted, a source exists and the page is visible. */
export function useChromeMirror(tabId: number | null): ChromeMirrorView {
  const source = useContext(ChromeMirrorSourceContext);
  const visible = useSyncExternalStore(subscribeVisibility, documentVisible, () => false);
  const [seen, setSeen] = useState<{ tabId: number; view: ChromeMirrorView } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the server's mirror stream, an external system, only while the tab is watched and the page visible.
  useEffect(() => {
    if (source === null || tabId === null || !visible) return;
    return source(tabId, (event) =>
      setSeen((previous) => ({
        tabId,
        view:
          event._tag === "frame"
            ? { status: "live", frame: event }
            : {
                status: event.state,
                frame:
                  event.state === "paused" && previous?.tabId === tabId
                    ? previous.view.frame
                    : null,
              },
      })),
    );
  }, [source, tabId, visible]);

  // A frame of the previous step's tab never shows under the next one.
  return seen !== null && seen.tabId === tabId ? seen.view : CONNECTING;
}

function Notice({ title, detail }: { readonly title: ReactNode; readonly detail: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center">
      <p className="text-xs font-medium text-label-secondary">{title}</p>
      <p className="text-2xs text-label-tertiary">{detail}</p>
    </div>
  );
}

/**
 * The live mirror of the owner's real headed Chrome tab, at the size of its frame. View-only:
 * nothing here reaches back into Chrome.
 */
export function LiveChromeMirror({ view }: { readonly view: ChromeMirrorView }) {
  const { status, frame } = view;
  return (
    <div
      data-harness-chrome-mirror={status}
      className="relative flex min-h-0 grow select-none items-center justify-center bg-muted"
    >
      {frame && status !== "closed" && status !== "unavailable" ? (
        <img
          alt={frame.title}
          src={`data:image/jpeg;base64,${frame.jpeg}`}
          draggable={false}
          className={
            status === "paused"
              ? "pointer-events-none size-full object-contain opacity-40"
              : "pointer-events-none size-full object-contain"
          }
        />
      ) : null}
      {status === "connecting" ? (
        <Notice
          title={<T>Connecting to your Chrome…</T>}
          detail={<T>The tab Claude drives shows here once your Chrome sends it.</T>}
        />
      ) : status === "paused" ? (
        <Notice
          title={<T>Paused</T>}
          detail={<T>The tab is in the background or its window is minimized in your Chrome.</T>}
        />
      ) : status === "closed" ? (
        <Notice
          title={<T>The tab was closed</T>}
          detail={<T>Claude opens a new tab in your Chrome for the next step.</T>}
        />
      ) : status === "unavailable" ? (
        <Notice
          title={<T>No live view</T>}
          detail={<T>The Resolver extension in your Chrome is not connected.</T>}
        />
      ) : null}
    </div>
  );
}
