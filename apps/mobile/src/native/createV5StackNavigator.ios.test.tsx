import type { ParamListBase, StackNavigationState } from "@react-navigation/native";
import { act, createContext, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Stack as NativeStack } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

type ScreenProps = ComponentProps<typeof NativeStack.Screen>;
const screens = vi.hoisted(() => new Map<string, ScreenProps>());

vi.mock("react-native", () => ({
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native-screens", () => ({
  Stack: {
    Host: ({ children }: { children?: ReactNode }) => children,
    Screen: (props: ScreenProps) => {
      screens.set(props.screenKey, props);
      return null;
    },
  },
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
  usePreventRemoveContext: () => ({ preventedRoutes: {} }),
}));
vi.mock("@react-navigation/native-stack", () => ({ NativeStackView: () => null }));
vi.mock("./V5StackHeader.ios", () => ({ V5StackHeader: () => null }));
vi.mock("./NativeColumnContent.ios", () => ({ NativeColumnContent: () => null }));
vi.mock("./NativeScrollViewMarker", () => ({
  NativeScrollEdgeEffectsContext: createContext(undefined),
}));

import { V5CardStackView, type V5StackViewProps } from "./createV5StackNavigator.ios";
import { NativeWorkspaceTabActivityContext } from "./v5-workspace-context";
import { createDeferredNavigation } from "../features/layout/deferred-navigation";

const home = { key: "home", name: "Home" };
const thread = { key: "thread", name: "Thread" };
const other = { key: "other", name: "Thread" };

function fire(
  key: string,
  event:
    | "onWillAppear"
    | "onDidAppear"
    | "onWillDisappear"
    | "onDidDisappear"
    | "onDismiss"
    | "onNativeDismiss",
) {
  // Dismissal handlers take the screen key; the appearance handlers ignore it.
  const handler = screens.get(key)?.[event] as ((screenKey: string) => void) | undefined;
  if (!handler) throw new Error(`No ${event} for ${key}`);
  act(() => handler(key));
}

function renderThreadStack(tabActive?: boolean, followNativePop?: (key: string | null) => void) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  screens.clear();
  let active = tabActive;
  let state: StackNavigationState<ParamListBase> = {
    key: "stack",
    type: "stack",
    stale: false,
    index: 1,
    routeNames: ["Home", "Thread"],
    routes: [home, thread],
    preloadedRoutes: [],
  };
  const navigation = { getState: () => state, emit: vi.fn(), dispatch: vi.fn() };
  const descriptor = (route: typeof home) => ({
    route,
    navigation,
    options: {},
    render: () => null,
  });
  const onRootVisibilityChange = vi.fn();
  const onNativePopChange = vi.fn(followNativePop);
  const root = createRoot(document.createElement("div"));
  const render = () => {
    const stack = (
      <V5CardStackView
        {...({
          state,
          navigation,
          descriptors: Object.fromEntries(
            state.routes.map((route) => [route.key, descriptor(route)]),
          ),
          describe: () => descriptor(home),
        } as unknown as V5StackViewProps)}
        onRootVisibilityChange={onRootVisibilityChange}
        onNativePopChange={onNativePopChange}
      />
    );
    act(() =>
      root.render(
        active === undefined ? (
          stack
        ) : (
          <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active === true }}>
            {stack}
          </NativeWorkspaceTabActivityContext>
        ),
      ),
    );
  };
  render();
  return {
    navigation,
    onRootVisibilityChange,
    onNativePopChange,
    /** Renders the stack after the router moves to `routes`. */
    showRoutes(routes: (typeof home)[]) {
      state = { ...state, index: routes.length - 1, routes };
      render();
    },
    /** Another tab covers this stack, or uncovers it. */
    showTab(shown: boolean) {
      active = shown;
      render();
    },
    unmount: () => act(() => root.unmount()),
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("hides the root when a detail card appears, including after a cancelled back swipe", () => {
  using stack = renderThreadStack(true);

  // Cold-start deep link: Home's initial willAppear arrives before the thread's.
  fire("home", "onWillAppear");
  fire("thread", "onWillAppear");
  expect(stack.onRootVisibilityChange).toHaveBeenLastCalledWith(false);

  fire("home", "onWillAppear");
  fire("thread", "onDidAppear");
  expect(stack.onRootVisibilityChange).toHaveBeenLastCalledWith(false);
});

// regression: #59101 a thread tapped while native Back popped a card opened alone, with no Back
it("opens a thread selected during native Back only after UIKit removes the popped card", async () => {
  const selection = createDeferredNavigation();
  using stack = renderThreadStack(undefined, (key) => selection.hold(key !== null));
  const log: string[] = [];
  stack.navigation.dispatch.mockImplementation((action: { type: string; source?: string }) =>
    log.push(`${action.type} ${action.source}`),
  );

  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  selection.run(() => log.push("select other"));
  // UIKit already removed the card, so committing the selection now would drop Home instead.
  expect(log).toEqual([]);

  fire("thread", "onNativeDismiss");
  expect(log).toEqual(["POP thread"]);
  await Promise.resolve();
  expect(log).toEqual(["POP thread", "select other"]);

  screens.clear();
  stack.showRoutes([home, other]);
  expect([...screens.keys()]).toEqual(["home", "other"]);
  expect(screens.get("other")?.activityMode).toBe("attached");
});

// A held selection waits for the pop's end, also when no native dismissal reports it.
it.each<[string, (stack: ReturnType<typeof renderThreadStack>) => void]>([
  [
    "the router drops the card before UIKit removes it",
    (stack) => {
      stack.showRoutes([home]);
      fire("thread", "onDismiss");
    },
  ],
  ["the stack unmounts", (stack) => stack.unmount()],
])("reports the end of a native Back pop when %s", (_, end) => {
  using stack = renderThreadStack();
  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith("thread");

  end(stack);
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith(null);
});

// UIKit has already taken the popped card off its stack: a card the router swaps in now would make
// react-native-screens pop the one beneath it (an abort in a debug build, no Back in a release).
it.each<[string, (typeof home)[]]>([
  ["another page", [home, other]],
  ["another tab", [home]],
])("leaves UIKit's stack alone while native Back pops, though the router shows %s", (_, routes) => {
  using stack = renderThreadStack();
  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");

  screens.clear();
  stack.showRoutes(routes);
  expect([...screens].map(([key, screen]) => [key, screen.activityMode])).toEqual([
    ["home", "attached"],
    ["thread", "attached"],
  ]);

  fire("home", "onDidAppear");
  fire("thread", "onNativeDismiss");
  screens.clear();
  stack.showRoutes(routes);
  expect([...screens].map(([key, screen]) => [key, screen.activityMode])).toEqual(
    routes.map((route) => [route.key, "attached"]),
  );
});

it("lets a card go that the router dropped while a back swipe was under way and then cancelled", () => {
  using stack = renderThreadStack();
  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  stack.showRoutes([home]);
  expect(screens.get("thread")?.activityMode).toBe("attached");

  fire("thread", "onWillAppear");
  fire("thread", "onDidAppear");
  expect(screens.get("thread")?.activityMode).toBe("detached");
});

it("does not put a card back that was leaving when native Back began on the next one", () => {
  using stack = renderThreadStack();
  stack.showRoutes([home, thread, other]);
  stack.showRoutes([home, thread]);
  expect(screens.get("other")?.activityMode).toBe("detached");

  fire("thread", "onWillDisappear");
  expect(screens.get("other")?.activityMode).toBe("detached");
});

// UIKit never reports the end of a pop whose tab it hid, and every selection waits for that end.
it("stops waiting for a pop when its tab is hidden, without popping the card again", () => {
  using stack = renderThreadStack(true);
  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  stack.showTab(false);
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith(null);

  stack.showTab(true);
  stack.showRoutes([home, other]);
  expect(screens.get("thread")?.activityMode).toBe("attached");
  expect(screens.get("other")?.activityMode).toBe("attached");

  fire("thread", "onNativeDismiss");
  screens.clear();
  stack.showRoutes([home, other]);
  expect([...screens.keys()]).toEqual(["home", "other"]);
});
