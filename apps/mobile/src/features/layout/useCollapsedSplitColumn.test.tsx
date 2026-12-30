import type { NavigationState } from "@react-navigation/native";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { threadSelectionDeferral } from "./deferred-navigation";
import { useCollapsedSplitColumn } from "./useCollapsedSplitColumn";

const route = (key: string) => ({ key, name: key }) as NavigationState["routes"][number];

function mountSplit(usesSplitView: boolean, onAbandoned = vi.fn()) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const state = { key: "root", index: 2, routes: [route("home"), route("page"), route("inner")] };
  const seen: { column?: ReturnType<typeof useCollapsedSplitColumn> } = {};
  function Split(props: { readonly tabActive: boolean }) {
    seen.column = useCollapsedSplitColumn({
      hostRef: { current: null },
      usesSplitView,
      compactColumn: "secondary",
      primaryKey: "home",
      tabActive: props.tabActive,
      onAbandoned,
      navigation: { getState: () => state, dispatch: vi.fn() },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const showTab = (tabActive: boolean) => act(() => root.render(<Split tabActive={tabActive} />));
  showTab(true);
  return {
    showTab,
    appearance: (
      type: "willAppear" | "didAppear" | "willDisappear" | "didDisappear",
      key: string,
    ) => act(() => seen.column!.followAppearance(type, key)),
    dismissed: (key: string) => act(() => seen.column!.onDismissed(key)),
    popping: () => seen.column!.nativelyPopping,
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it.each([true, false])(
  "knows the page native Back is popping until UIKit is done (columns: %s)",
  async (columns) => {
    const selected = vi.fn();
    using split = mountSplit(columns);

    split.appearance("willDisappear", "inner");
    split.appearance("willAppear", "page");
    expect(split.popping()).toBe("inner");
    threadSelectionDeferral.run(selected);
    expect(selected).not.toHaveBeenCalled();

    // Back in a tab that was left in mid pop, the page beneath appears while the pop is unfinished.
    split.appearance("didAppear", "page");
    expect(split.popping()).toBe("inner");
    split.dismissed("inner");
    expect(split.popping()).toBeNull();
    await Promise.resolve();
    expect(selected).toHaveBeenCalledOnce();
  },
);

it("ends a pop that was cancelled", () => {
  using split = mountSplit(true);
  split.appearance("willDisappear", "inner");
  split.appearance("willAppear", "page");
  split.appearance("willAppear", "inner");
  split.appearance("didAppear", "inner");
  expect(split.popping()).toBeNull();
});

it("stops waiting for a pop when its tab is hidden, since UIKit never reports its end", async () => {
  const abandoned = vi.fn();
  const selected = vi.fn();
  using split = mountSplit(true, abandoned);
  split.appearance("willDisappear", "inner");
  split.appearance("willAppear", "page");
  threadSelectionDeferral.run(selected);
  split.showTab(false);
  expect(abandoned).toHaveBeenCalledExactlyOnceWith("inner");
  expect(split.popping()).toBeNull();
  await Promise.resolve();
  expect(selected).toHaveBeenCalledOnce();
});

it("does not take the list beside the page for a page that native Back uncovers", () => {
  using split = mountSplit(true);
  split.appearance("willDisappear", "inner");
  split.appearance("didAppear", "home");
  expect(split.popping()).toBe("inner");
});

it("leaves another tab's pop alone, whose end is not its to tell", async () => {
  const selected = vi.fn();
  using shown = mountSplit(true);
  using other = mountSplit(true);
  shown.appearance("willDisappear", "inner");
  threadSelectionDeferral.run(selected);
  other.appearance("willAppear", "page");
  other.appearance("didAppear", "page");
  await Promise.resolve();
  expect(selected).not.toHaveBeenCalled();
});
