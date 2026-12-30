import type { NavigationAction, NavigationState } from "@react-navigation/native";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type { SplitHostCommands } from "react-native-screens";
import {
  collapsedSplitTransition,
  type CollapsedSplitColumn,
} from "../../native/workspace-stack-projection";
import { threadSelectionDeferral } from "./deferred-navigation";
import { setNativelyPoppingWorkspaceRoute } from "./workspace/workspace-detail-selection";

type Appearance = "willAppear" | "didAppear" | "willDisappear" | "didDisappear";

/**
 * Native Back takes a card off UIKit's stack when the pop starts. A selection that mounts before
 * the pop ends makes react-native-screens drop Home in that card's place, leaving the selection
 * with no Back, so opening a thread or a Settings page waits until UIKit finishes or cancels the
 * pop.
 */
export function followNativePop(key: string | null) {
  setNativelyPoppingWorkspaceRoute(key);
  threadSelectionDeferral.hold(key !== null);
}

/**
 * Keeps the column a collapsed split shows in step with the router's active detail, and knows the
 * detail native Back is popping. UIKit has that page off its stack already, so its column must not
 * take the router's changes until the pop ends: popping it once more would take the page beneath.
 */
export function useCollapsedSplitColumn(input: {
  readonly hostRef: RefObject<SplitHostCommands | null>;
  readonly usesSplitView: boolean;
  readonly compactColumn: CollapsedSplitColumn["visible"];
  readonly primaryKey: string;
  readonly tabActive: boolean;
  /** UIKit hid the tab in mid pop and will not report that the page is gone. */
  readonly onAbandoned: (key: string) => void;
  readonly navigation: {
    readonly getState: () => Pick<NavigationState, "key" | "index" | "routes">;
    readonly dispatch: (action: NavigationAction) => void;
  };
}) {
  const { hostRef, usesSplitView, compactColumn, tabActive, onAbandoned } = input;
  const collapsed = useRef(!usesSplitView);
  const column = useRef<CollapsedSplitColumn>({ visible: compactColumn, leaving: null });
  const [nativelyPopping, setNativelyPopping] = useState<string | null>(null);
  const follow = (next: CollapsedSplitColumn) => {
    const { leaving } = column.current;
    column.current = next;
    // Every tab has its own split; one that pops nothing must not end the pop of another.
    if (next.leaving === leaving) return;
    setNativelyPopping(next.leaving);
    followNativePop(next.leaving);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the pop when this split unmounts, since UIKit can no longer end it
  useEffect(
    () => () => {
      if (column.current.leaving !== null) followNativePop(null);
    },
    [],
  );

  const abandon = useEffectEvent(() => {
    const { leaving } = column.current;
    if (leaving === null) return;
    onAbandoned(leaving);
    follow({ ...column.current, leaving: null });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- UIKit never reports the end of a pop whose tab it hid
  useEffect(() => {
    if (!tabActive) abandon();
  }, [tabActive]);

  const showCompactColumn = () => {
    if (usesSplitView || column.current.visible === compactColumn) return;
    column.current = { ...column.current, visible: compactColumn };
    hostRef.current?.show(compactColumn);
  };
  // Every commit, not only when compactColumn changes: a thread picked while folded Back reveals
  // the list survives Back's pop, so the router keeps a detail while UIKit shows the list.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the native split host which column to show while collapsed
  useEffect(showCompactColumn);

  return {
    nativelyPopping,
    /** Nothing appears when a pop ends in a hidden tab; the page still reports that it is gone. */
    onDismissed: (key: string) => {
      if (column.current.leaving === key) follow({ ...column.current, leaving: null });
    },
    followAppearance: (type: Appearance, key: string) => {
      const expanded = !collapsed.current || usesSplitView;
      // The list beside the page comes and goes without the page's stack changing.
      if (expanded && key === input.primaryKey) return;
      const transition = collapsedSplitTransition(
        column.current,
        { type, key },
        input.navigation.getState(),
        input.primaryKey,
      );
      follow(transition.column);
      if (expanded) return;
      // A pop re-renders and the effect above follows it; without one, nothing would re-render.
      if (transition.pop) input.navigation.dispatch(transition.pop);
      else showCompactColumn();
    },
    onCollapse: () => {
      collapsed.current = true;
      follow({ visible: compactColumn, leaving: null });
    },
    onExpand: () => {
      collapsed.current = false;
      follow({ ...column.current, leaving: null });
    },
  };
}
