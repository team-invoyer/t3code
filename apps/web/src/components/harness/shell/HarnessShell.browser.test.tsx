import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { hasMcpFailuresAtom } from "~/state/presentation";

import { act, render } from "../../../../test/render";
import { useCommandPaletteStore } from "../../../commandPaletteStore";
import { installCommandPaletteCommands } from "../../../shortcuts/commandPaletteCommands";

import { CommandPalette } from "../../CommandPalette";
import { HarnessAppSidebar } from "./HarnessAppSidebar";
import { HarnessSidebar } from "./HarnessSidebar";
import { HarnessTopBar } from "./HarnessTopBar";

const NAV_ROWS = [
  "Today",
  "Waiting on you",
  "Tickets",
  "Projects",
  "Sessions",
  "Testing runs",
  "Council",
  "Accounts & usage",
  "1 · Brainstorm",
  "2 · Coding",
  "3 · Testing & shipping",
  "Blocked",
  "Night queue",
  "Units board",
  "Client drafts",
  "Run & preview",
  "Scheduled",
  "Usage",
  "Search",
  "Servers",
  "Archived",
  "Rules & gates",
  "Settings",
];

function currentRows(container: HTMLElement) {
  return [...container.querySelectorAll('[aria-current="page"]')].map(
    (element) => element.textContent,
  );
}

describe("Resolver shell", () => {
  it("marks Settings with a warning dot only while an MCP server failed to start", async () => {
    for (const failed of [true, false]) {
      const registry = AtomRegistry.make({
        initialValues: [Atom.initialValue(hasMcpFailuresAtom, failed)],
      });
      await using screen = await render(
        <RegistryContext value={registry}>
          <HarnessAppSidebar />
        </RegistryContext>,
      );
      const settings = screen.container.querySelector('[data-harness-nav="settings"]');
      await expect.element(page.getByRole("link", { name: "Settings" })).toBeVisible();
      expect(settings?.querySelector(".bg-warning") !== null).toBe(failed);
    }
  });

  it("renders every nav row and follows the route with the active row", async () => {
    await using screen = await render(<HarnessSidebar />, { router: "/sessions" });
    const nav = page.getByRole("navigation", { name: "Resolver" });
    await expect.element(nav).toBeVisible();
    const rows = [...screen.container.querySelectorAll("[data-harness-nav]")].map(
      (row) => row.textContent,
    );
    expect(rows).toEqual(NAV_ROWS);
    expect(currentRows(screen.container)).toEqual(["Sessions"]);

    await screen.rerender(<HarnessSidebar badges={{ waiting: 5, sessions: 7 }} />);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-harness-nav="waiting"]')?.textContent).toBe(
        "Waiting on you5",
      ),
    );
    expect(currentRows(screen.container)).toEqual(["Sessions7"]);

    await act(() => screen.router!.navigate({ to: "/archived" }));
    await vi.waitFor(() => expect(currentRows(screen.container)).toEqual(["Archived"]));

    await act(() => screen.router!.navigate({ to: "/harness/settings" }));
    await vi.waitFor(() => expect(currentRows(screen.container)).toEqual(["Settings"]));

    await userEvent.click(nav.getByRole("link", { name: "Council", exact: true }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/council"));
    expect(currentRows(screen.container)).toEqual(["Council"]);

    await userEvent.click(nav.getByRole("link", { name: "2 · Coding" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/parts/coding"));
    expect(currentRows(screen.container)).toEqual(["2 · Coding"]);
  });

  it("opens the command palette from the top bar search and its shortcut", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
    await using screen = await render(
      <CommandPalette>
        <HarnessTopBar title="Sessions" subtitle="7 live" />
      </CommandPalette>,
    );
    using _commands = { [Symbol.dispose]: installCommandPaletteCommands(screen.router!) };
    const search = page.getByRole("button", { name: "Search" });
    expect(search.element().textContent).toBe("Ticket, session or branchCtrl+K");

    await userEvent.click(search);
    await vi.waitFor(() => expect(useCommandPaletteStore.getState().open).toBe(true));

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(useCommandPaletteStore.getState().open).toBe(false));

    await userEvent.keyboard("{Control>}k{/Control}");
    await vi.waitFor(() => expect(useCommandPaletteStore.getState().open).toBe(true));
  });

  it("leaves the title bars undraggable in a browser", async () => {
    await using screen = await render(
      <>
        <HarnessSidebar />
        <HarnessTopBar title="Sessions" />
      </>,
    );
    await expect.element(screen.getByRole("button", { name: "Search" })).toBeVisible();
    expect(screen.container.querySelector("[data-harness-topbar]")).not.toBeNull();
    expect(screen.container.querySelector("[data-harness-sidebar-title]")).not.toBeNull();
    expect(screen.container.querySelector(".drag-region")).toBeNull();
  });
});
