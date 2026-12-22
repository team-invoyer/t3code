import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render, stubGlobal } from "../../test/render";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The sidebar needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./harness/shell/HarnessAppSidebar"), () => ({
  HarnessAppSidebar: (() => null) as never,
}));

import { AppSidebarLayout } from "./AppSidebarLayout";
import { HarnessTopBar } from "./harness/shell/HarnessTopBar";

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });
});

// regression: #19079
it("disables macOS window dragging in native fullscreen and restores it on exit", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  let setFullscreen: (fullscreen: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    getWindowFullscreenState: () => true,
    onWindowFullscreenStateChange: (listener: (fullscreen: boolean) => void) => {
      setFullscreen = listener;
      return () => {};
    },
    onMenuAction: () => () => {},
  });
  await using screen = await render(
    <AppSidebarLayout>
      <header className="drag-region" />
    </AppSidebarLayout>,
  );
  const titlebar = screen.getByRole("banner").element();
  const region = () => getComputedStyle(titlebar).getPropertyValue("-webkit-app-region");
  expect(region()).not.toBe("drag");
  await act(() => setFullscreen(false));
  expect(region()).toBe("drag");
});

// The window buttons and the sidebar button sit over the bar once the sidebar is hidden.
it.each([1280, 640, 400])(
  "keeps the page title clear of the window buttons with the sidebar hidden (%i px)",
  async (width) => {
    await page.viewport(width, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    using _bridge = stubGlobal("desktopBridge", {
      getWindowFullscreenState: () => false,
      onWindowFullscreenStateChange: () => () => {},
      onMenuAction: () => () => {},
    });
    await using screen = await render(
      <AppSidebarLayout>
        <main className="min-w-0 grow p-2.5">
          <HarnessTopBar title="Waiting on you" subtitle="5 items" />
        </main>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;
    if (wrapper.getAttribute("data-sidebar-state") === "expanded") {
      await userEvent.keyboard("{Meta>}b{/Meta}");
    }
    const toggle = screen.getByRole("button", { name: /Toggle main sidebar/ });
    await expect.element(toggle).toBeVisible();
    const box = (element: Element) => element.getBoundingClientRect();
    const title = box(screen.getByRole("heading", { name: "Waiting on you" }).element());
    expect(title.left).toBeGreaterThanOrEqual(box(toggle.element()).right);
    const search = box(screen.getByRole("button", { name: "Search" }).element());
    expect(title.right).toBeLessThanOrEqual(search.left);
    expect(search.right).toBeLessThanOrEqual(width);
  },
);
