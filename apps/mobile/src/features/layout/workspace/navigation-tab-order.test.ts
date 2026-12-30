import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  resolveSelectedNavigationTab,
  visibleNavigationTabs,
  type NavigationTab,
} from "./navigation-tab-order";
import {
  initialWorkspaceTabsState,
  resolveWorkspaceTabOrder,
  workspaceTabOf,
} from "./workspace-tabs-state";

const TABS = ["waiting", "tickets", "threads"];

describe("navigation tab order", () => {
  it("moves a saved Usage or PRs tab to Waiting", () => {
    const saved = ["usage", "pullRequests", "threads"];
    for (const tab of ["usage", "pullRequests", "issues", "workflows"] satisfies NavigationTab[]) {
      const hidden = effectiveHiddenNavigationTabs(["usage", "issues"], tab, "issues");
      const order = resolveWorkspaceTabOrder(saved);
      expect(order).toEqual(TABS);
      expect(visibleNavigationTabs(order, hidden)).toEqual(TABS);
      expect(resolveSelectedNavigationTab(order, hidden, tab)).toBe("waiting");
    }
  });

  // Pull requests and issues took turns in one place of the bar, and one of the two was hidden.
  it.each(["pullRequests", "issues", undefined])(
    "keeps every tab whatever the shared place held last (%s)",
    (last) => {
      const hidden = effectiveHiddenNavigationTabs(undefined, "threads", last);
      expect(visibleNavigationTabs(undefined, hidden)).toEqual(TABS);
    },
  );

  it("opens on Waiting, and a linked page on the list it belongs to", () => {
    expect(initialWorkspaceTabsState().selectedTab).toBe("waiting");
    expect(workspaceTabOf(undefined)).toBe("waiting");
    expect(workspaceTabOf("Thread")).toBe("threads");
    expect(workspaceTabOf("HarnessTicket")).toBe("tickets");
    // Their own lists are gone; a chat leads to them.
    expect(workspaceTabOf("PullRequest")).toBe("threads");
    expect(workspaceTabOf("Issue")).toBe("threads");
  });
});
