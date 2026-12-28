import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import { Atom, AtomRegistry } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { hasMcpFailuresAtom } from "~/state/presentation";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture } from "~/test-fixtures";

import { chatStep, chatStepMap } from "../../../../test/chatSteps";
import { act, render } from "../../../../test/render";
import { useCommandPaletteStore } from "../../../commandPaletteStore";
import { installCommandPaletteCommands } from "../../../shortcuts/commandPaletteCommands";

import { CommandPalette } from "../../CommandPalette";
import { chatStepsAtom } from "../steps/nextSteps";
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

/** A coordinator, or with `parent` a sub-session it delegated; `at` is the minute it was created. */
function session(
  id: string,
  {
    at = 0,
    parent,
    code,
    ...overrides
  }: Partial<EnvironmentThreadShell> & {
    readonly at?: number;
    readonly parent?: string;
    readonly code?: string;
  } = {},
): EnvironmentThreadShell {
  return {
    ...makeThreadFixture({
      id: ThreadId.make(id),
      title: id,
      lineage: {
        rootThreadId: ThreadId.make(parent ?? id),
        parentThreadId: parent === undefined ? null : ThreadId.make(parent),
        relationshipToParent: parent === undefined ? null : "subagent",
      },
    }),
    createdAt: new Date(Date.UTC(2026, 11, 22, 9, at)).toISOString(),
    issues:
      code === undefined
        ? []
        : [{ tracker: "invoyer", key: code, displayKey: code } as ThreadIssueLink],
    ...overrides,
  };
}

const COMMAND = { kind: "request", request: "command", questions: 1, signoff: null } as const;

const registryWith = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  chats: ReadonlyArray<HarnessChatStep> = [],
) =>
  AtomRegistry.make({
    initialValues: [
      Atom.initialValue(chatStepsAtom, chatStepMap(chats)),
      Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, shells),
      Atom.initialValue(hasMcpFailuresAtom, false),
    ],
  });

const sessionRows = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-harness-sidebar-session]")].map((row) =>
    row.getAttribute("data-harness-sidebar-session"),
  );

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

  it("nests sub-sessions under their coordinator and opens the one clicked", async () => {
    const registry = registryWith(
      [
        session("coordinator", { code: "INVR-595", title: "INVR-595 Resolver gaps" }),
        session("child", { parent: "coordinator", at: 1, title: "Sidebar" }),
        session("other", { at: 2, title: "Untitled work" }),
      ],
      [chatStep("child", COMMAND)],
    );
    await using screen = await render(
      <RegistryContext value={registry}>
        <HarnessAppSidebar />
      </RegistryContext>,
    );
    const group = page.getByRole("group", { name: "Open sessions" });
    await expect.element(group).toBeVisible();
    expect(sessionRows(screen.container)).toEqual(["coordinator", "child", "other"]);
    // The coordinator repeats nothing: only the asking session says it waits.
    await expect
      .element(group.getByRole("link", { name: "INVR-595 Resolver gaps · Idle", exact: true }))
      .toBeVisible();
    const child = group.getByRole("link", { name: "Sidebar · Allow a command · waits on you" });

    await userEvent.click(child);
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/environment-test/child"),
    );
    await expect.element(child).toHaveAttribute("aria-current", "page");
    expect(currentRows(screen.container)).toHaveLength(1);

    // Folded, the coordinator stands for the sub-session that waits.
    const fold = group.getByRole("button", { name: "Sub-sessions of INVR-595" });
    await userEvent.click(fold);
    await expect.element(fold).toHaveAttribute("aria-expanded", "false");
    expect(sessionRows(screen.container)).toEqual(["coordinator", "other"]);
    expect(
      screen.container.querySelector('[data-harness-sidebar-session="coordinator"]')?.textContent,
    ).toBe("INVR-595Resolver gaps1");
    await expect
      .element(
        group.getByRole("link", {
          name: "INVR-595 Resolver gaps · Idle · 1 waiting on you in sub-sessions",
        }),
      )
      .toBeVisible();
    await userEvent.click(fold);
    expect(sessionRows(screen.container)).toEqual(["coordinator", "child", "other"]);
  });

  it("scrolls 60 sessions inside their section and lists them once per change", async () => {
    let runs = 0;
    const shells = Array.from({ length: 60 }, (_, index) =>
      session(`session-${index}`, { at: index }),
    );
    // Only the session list reads a title; a spread skips a property that is not enumerable.
    const counted = (shell: EnvironmentThreadShell) =>
      Object.defineProperty({ ...shell }, "title", {
        enumerable: false,
        get: () => {
          runs += 1;
          return shell.title;
        },
      });
    const registry = registryWith([counted(shells[0]!), ...shells.slice(1)]);
    await using screen = await render(
      <RegistryContext value={registry}>
        <HarnessAppSidebar />
      </RegistryContext>,
    );
    expect(sessionRows(screen.container)).toHaveLength(60);
    expect(runs).toBe(1);
    const list = screen.container.querySelector("[data-harness-sidebar-sessions]")!;
    expect(list.scrollHeight).toBe(60 * 26);

    await act(() => screen.router!.navigate({ to: "/sessions" }));
    await vi.waitFor(() => expect(currentRows(screen.container)).toEqual(["Sessions"]));
    await act(() => registry.ensureNode(hasMcpFailuresAtom).setInitialValue(true));
    expect(screen.container.querySelector(".bg-warning")).not.toBeNull();
    expect(runs).toBe(1);

    await act(() =>
      registry
        .ensureNode(environmentThreadShells.quietThreadShellsAtom)
        .setInitialValue([counted(shells[0]!), ...shells.slice(1, 59)]),
    );
    expect(sessionRows(screen.container)).toHaveLength(59);
    expect(runs).toBe(2);
  });

  it("gives the open sessions the free height before they scroll", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    const sidebarOf = (count: number) => {
      const shells = Array.from({ length: count }, (_, index) =>
        // The first has a sub-session, which can be folded.
        session(`session-${index}`, { at: index, ...(index === 1 && { parent: "session-0" }) }),
      );
      return (
        <RegistryContext key={count} value={registryWith(shells)}>
          <div className="flex h-dvh w-62.5 flex-col">
            <HarnessAppSidebar />
          </div>
        </RegistryContext>
      );
    };
    await using screen = await render(sidebarOf(12));
    const box = (selector: string) =>
      screen.container.querySelector(selector)!.getBoundingClientRect();
    const list = () => screen.container.querySelector("[data-harness-sidebar-sessions]")!;
    const nav = () => screen.container.querySelector("[data-harness-sidebar]")!;
    const inView = (id: string) => box(`[data-harness-nav="${id}"]`).bottom <= window.innerHeight;
    const parts = '[role="group"][aria-label="Parts"]';

    // The owner's window: every session shows, and nothing has to scroll.
    await page.viewport(1200, 1265);
    expect(list().clientHeight).toBe(12 * 26);
    expect(nav().scrollHeight).toBe(nav().clientHeight);
    // More than fit: the list takes what is free, and the rest of the menu stays on screen.
    await screen.rerender(sidebarOf(60));
    expect(list().clientHeight).toBeGreaterThan(12 * 26);
    expect(list().scrollHeight).toBe(60 * 26);
    expect(nav().scrollHeight).toBe(nav().clientHeight);
    expect(inView("settings")).toBe(true);
    expect(box(parts).top).toBeGreaterThanOrEqual(list().getBoundingClientRect().bottom);

    // A low window keeps eight rows, and the menu scrolls to the rest.
    await page.viewport(1200, 500);
    expect(list().clientHeight).toBe(8 * 26);
    expect(box(parts).top).toBeGreaterThanOrEqual(list().getBoundingClientRect().bottom);
    expect(inView("settings")).toBe(false);
    screen.container.querySelector('[data-harness-nav="settings"]')!.scrollIntoView();
    expect(inView("settings")).toBe(true);
    // Few sessions, or folded ones, leave no gap.
    await screen.rerender(sidebarOf(3));
    expect(list().clientHeight).toBe(3 * 26);
    await userEvent.click(page.getByRole("button", { name: /^Sub-sessions of/u }));
    expect(list().clientHeight).toBe(2 * 26);
  });

  it("has no session section without open sessions", async () => {
    await using screen = await render(
      <RegistryContext
        value={registryWith([session("closed", { archivedAt: "2026-12-22T09:00:00.000Z" })])}
      >
        <HarnessAppSidebar />
      </RegistryContext>,
    );
    await expect.element(page.getByRole("link", { name: "Sessions" })).toBeVisible();
    expect(page.getByRole("group", { name: "Open sessions" }).query()).toBeNull();
    expect(sessionRows(screen.container)).toEqual([]);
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
