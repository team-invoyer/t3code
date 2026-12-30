import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type HarnessLiveComputer,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { serverEnvironment } from "~/state/server";

import { computerValues, knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { HarnessSettingsPage } from "../settings/HarnessSettingsPage";
import { owedAtom, startLiveWork } from "./liveComputer";

const ON_A: HarnessLiveComputer = { environmentId: MAC_A, name: "Mac A" };
const having = (choice: HarnessLiveComputer | null): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  harnessLiveComputer: choice,
});

/** The app of Mac A, with what each server has, and every save it sends. */
function setup(
  known: Parameters<typeof computerValues>[0],
  a: HarnessLiveComputer | null,
  b: HarnessLiveComputer | null = a,
  desktop?: { readonly setRunsWhenClosed: (runs: boolean) => Promise<void> },
) {
  localStorage.clear();
  const registry = knownComputers(known, [
    [serverEnvironment.settingsValueAtom(MAC_A), having(a)],
    [serverEnvironment.settingsValueAtom(MAC_B), having(b)],
  ]);
  const saved: Array<string> = [];
  const save = vi.spyOn(serverEnvironment.updateSettings, "run").mockImplementation(((
    _registry: unknown,
    { environmentId, input }: { environmentId: string; input: { patch: ServerSettings } },
  ) => {
    saved.push(`${environmentId}: ${input.patch.harnessLiveComputer?.name ?? "own"}`);
    return Effect.succeed({});
  }) as never);
  const stop = startLiveWork(registry, desktop as never);
  return {
    registry,
    saved,
    ui: (
      <RegistryContext value={registry}>
        <HarnessSettingsPage />
      </RegistryContext>
    ),
    [Symbol.dispose]: () => {
      stop();
      save.mockRestore();
      registry.dispose();
      localStorage.clear();
    },
  };
}
const select = () => page.getByRole("combobox", { name: "Live work runs on" });

describe("Live work runs on", () => {
  it("offers the ticket's own computer and the connected ones, and saves on each of them", async () => {
    using app = setup({ a: "connected", b: "connected", c: "backoff" }, null);
    await using _screen = await render(app.ui);
    await expect.element(select()).toHaveTextContent("The ticket's own computer");
    await userEvent.click(select());
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent),
      ).toEqual(["The ticket's own computer", "Mac A", "Mac B"]),
    );
    await userEvent.click(page.getByRole("option", { name: "Mac A" }));
    await vi.waitFor(() => expect(app.saved).toContain("mac-a: Mac A"));
    await expect
      .element(page.getByText("Not connected: Mac C. This is saved there at the next connection."))
      .toBeVisible();
    // Known again after a restart of the app.
    expect(app.registry.get(owedAtom)).toContain("mac-c");
    expect(localStorage.getItem("resolver:live-computer-owed:v1")).toContain("mac-c");
  });

  it("names a computer with another choice, and saves there only on a click", async () => {
    using app = setup({ a: "connected", b: "connected" }, ON_A, null);
    await using _screen = await render(app.ui);
    await expect.element(select()).toHaveTextContent("Mac A");
    await expect.element(page.getByText("Mac B still has another choice.")).toBeVisible();
    expect(app.saved).toEqual([]);
    await userEvent.click(page.getByRole("button", { name: "Save there too" }));
    await vi.waitFor(() => expect(app.saved).toEqual(["mac-b: Mac A"]));
  });

  it("keeps the chosen one in sight while it is off", async () => {
    const onB = { environmentId: MAC_B, name: "Mac B" };
    using app = setup({ a: "connected", b: "backoff" }, onB);
    await using _screen = await render(app.ui);
    await expect.element(select()).toHaveTextContent("Mac B · not connected");
  });

  it("asks nothing where there is only one computer", async () => {
    using app = setup({ a: "connected" }, null);
    await using screen = await render(app.ui);
    await expect.element(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Live work");
  });
});

it.each([
  ["this app's own computer is named", ON_A, [true]],
  ["another one is named", { environmentId: MAC_B, name: "Mac B" }, [false]],
  ["none is named", null, [false]],
])("goes on behind a closed window only while %s", async (_when, choice, expected) => {
  const setRunsWhenClosed = vi.fn(async (_runs: boolean) => {});
  using _app = setup({ a: "connected", b: "connected" }, choice, choice, { setRunsWhenClosed });
  expect(setRunsWhenClosed.mock.calls.flat()).toEqual(expected);
});
