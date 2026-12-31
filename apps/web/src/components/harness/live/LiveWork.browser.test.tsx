import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type HarnessLiveComputer,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { testCard } from "@t3tools/client-runtime/harness/test-card";
import { HarnessTestsError } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { environmentCatalog } from "~/connection/catalog";
import { steadyPresses } from "~/lib/steadyPresses";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";

import { computerValues, knownComputers, MAC_A, MAC_B, rightsOn } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { harnessTest, testQuestion } from "../../../../test/tests";
import { LiveStepNotice } from "../tests/LiveStepNotice";
import { TestAnswers } from "../tests/TestAnswers";
import { HarnessSettingsPage } from "../settings/HarnessSettingsPage";
import { owedAtom, startLiveWork } from "./liveComputer";

const named = (environmentId: typeof MAC_A, name: string) => ({ environmentId, name });
const ON_A: HarnessLiveComputer = { ...named(MAC_A, "Mac A"), takesFrom: [] };
const ON_B: HarnessLiveComputer = { ...named(MAC_B, "Mac B"), takesFrom: [] };
const having = (choice: HarnessLiveComputer | null): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  harnessLiveComputer: choice,
});

/** The app of Mac A, with what each server has, and every save it sends. */
function setup(
  known: Parameters<typeof computerValues>[0],
  a: HarnessLiveComputer | null,
  b: HarnessLiveComputer | null = a,
  {
    desktop,
    others = [],
    unknown = [],
  }: {
    readonly desktop?: { readonly setRunsWhenClosed: (runs: boolean) => Promise<void> };
    /** Computers where this device may only look and chat. */
    readonly others?: ReadonlyArray<typeof MAC_A>;
    /** Computers that have not said yet what this device may do there. */
    readonly unknown?: ReadonlyArray<typeof MAC_A>;
  } = {},
) {
  localStorage.clear();
  const registry = knownComputers(known, [
    [serverEnvironment.settingsValueAtom(MAC_A), having(a)],
    [serverEnvironment.settingsValueAtom(MAC_B), having(b)],
    ...others.map((id) => rightsOn(id, false)),
    ...unknown.map(
      (id) => [environmentSession.sessionStateAtom(id), AsyncResult.initial(true)] as const,
    ),
  ]);
  const saved: Array<string> = [];
  const save = vi.spyOn(serverEnvironment.updateSettings, "run").mockImplementation(((
    _registry: unknown,
    { environmentId, input }: { environmentId: string; input: { patch: ServerSettings } },
  ) => {
    const live = input.patch.harnessLiveComputer;
    const names = [live?.name ?? "own", ...(live?.takesFrom ?? []).map(({ name }) => name)];
    saved.push(`${environmentId}: ${names.join(" < ")}`);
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
    {
      // The second click of a double click on the list is no choice.
      using _steady = {
        [Symbol.dispose]: () => void Object.assign(steadyPresses, { isWaiting: false }),
      };
      steadyPresses.isWaiting = true;
      await userEvent.click(page.getByRole("option", { name: "Mac A" }));
      expect(app.saved).toEqual([]);
    }
    await userEvent.click(page.getByRole("option", { name: "Mac A" }));
    await vi.waitFor(() => expect(app.saved).toContain("mac-a: Mac A < Mac B"));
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
    using app = setup({ a: "connected", b: "backoff" }, ON_B);
    await using _screen = await render(app.ui);
    await expect.element(select()).toHaveTextContent("Mac B · not connected");
  });

  it("has one button for a computer that came later, and one to take it off again", async () => {
    using app = setup({ a: "connected", b: "connected" }, ON_A);
    await using screen = await render(app.ui);
    await userEvent.click(page.getByRole("button", { name: "Allow live work" }));
    await vi.waitFor(() => expect(app.saved).toEqual(["mac-a: Mac A < Mac B"]));
    await screen[Symbol.asyncDispose]();

    // Those it takes work from stand in its own row, each with a way off the list.
    using listed = setup(
      { a: "connected", b: "connected" },
      {
        ...ON_A,
        // One was renamed since, and one is no longer known here.
        takesFrom: [named(MAC_B, "Old name"), named(EnvironmentId.make("mac-x"), "Mac X")],
      },
    );
    await using _second = await render(listed.ui);
    const takes = page.getByRole("list", { name: "Takes work from:" });
    await expect.element(takes).toHaveTextContent("Mac BMac X");
    expect(page.getByRole("button", { name: "Allow live work", exact: true }).query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Don't take work from Mac B" }));
    await vi.waitFor(() => expect(listed.saved).toEqual(["mac-a: Mac A < Mac X"]));
  });

  it("never offers a computer that is not the owner's", async () => {
    using app = setup({ a: "connected", b: "connected" }, ON_A, ON_A, { others: [MAC_B] });
    await using _screen = await render(app.ui);
    await expect.element(select()).toHaveTextContent("Mac A");
    expect(page.getByRole("button", { name: "Allow live work" }).query()).toBeNull();
    await userEvent.click(select());
    await expect.element(page.getByRole("option", { name: "Mac A" })).toBeVisible();
    expect(page.getByRole("option", { name: "Mac B" }).query()).toBeNull();
  });

  it("offers a computer only once it is known to be the owner's, and says so in the ticket", async () => {
    using app = setup({ a: "connected", b: "connected" }, ON_A, ON_A, { unknown: [MAC_B] });
    const test = harnessTest("accepted", {
      liveStep: { computer: "Mac A", state: "waiting", since: "2026-12-30T09:00:00.000Z" },
    });
    await using _screen = await render(
      <RegistryContext value={app.registry}>
        <HarnessSettingsPage />
        <LiveStepNotice
          environmentId={MAC_B}
          test={test}
          step={testCard(test, mSource)!.liveStep}
          askAgain={null}
          isInHeading={false}
          takeBack={null}
          off={null}
        />
      </RegistryContext>,
    );
    await expect.element(select()).toHaveTextContent("Mac A");
    expect(page.getByRole("button", { name: "Allow live work" }).query()).toBeNull();
    await userEvent.click(select());
    await expect.element(page.getByRole("option", { name: "Mac A" })).toBeVisible();
    expect(page.getByRole("option", { name: "Mac B" }).query()).toBeNull();
  });

  it("says in the ticket why its step does not go on, with the button that lets it", async () => {
    const test = harnessTest("accepted", {
      liveStep: { computer: "Mac A", state: "waiting", since: "2026-12-30T09:00:00.000Z" },
    });
    const notice = (live: HarnessLiveComputer) => {
      const app = setup({ a: "connected", b: "connected" }, live);
      return {
        app,
        ui: (
          <RegistryContext value={app.registry}>
            <LiveStepNotice
              environmentId={MAC_B}
              test={test}
              step={testCard(test, mSource)!.liveStep}
              askAgain={null}
              isInHeading={false}
              takeBack={null}
              off={null}
            />
          </RegistryContext>
        ),
      };
    };
    {
      const { app, ui } = notice(ON_A);
      using _app = app;
      await using _screen = await render(ui);
      await expect.element(page.getByText("Mac B may not put work live yet")).toBeVisible();
      expect(page.getByText("Waits for your Mac A").query()).toBeNull();
      await userEvent.click(page.getByRole("button", { name: "Allow live work" }));
      await vi.waitFor(() => expect(app.saved).toEqual(["mac-a: Mac A < Mac B"]));
    }
    const { app, ui } = notice({ ...ON_A, takesFrom: [named(MAC_B, "Mac B")] });
    using _app = app;
    await using _screen = await render(ui);
    await expect.element(page.getByText("Waits for your Mac A")).toBeVisible();
    expect(page.getByRole("button").query()).toBeNull();
  });

  it("lets a refused answer through once its computer is allowed", async () => {
    const other = "Mac A is at its live step now.";
    let refusal = other;
    const text = "Put it live now?\nCommands on the live system:\n  ssh app bin/reload";
    const test = harnessTest("ready", {
      question: testQuestion({ kind: "go-live", text, options: ["Put it live", "Not yet"] }),
    });
    using app = setup({ a: "connected", b: "connected" }, ON_A);
    const answers = (
      <RegistryContext value={app.registry}>
        <TestAnswers
          environmentId={MAC_B}
          test={test}
          question={test.question!}
          card={testCard(test, mSource)!}
          send={async () =>
            AsyncResult.failure(
              Cause.fail(new HarnessTestsError({ reason: "merge-refused", detail: refusal })),
            )
          }
          takeBack={null}
          off={null}
          place="page"
          beside={null}
        />
      </RegistryContext>
    );
    await using _screen = await render(answers);
    const allow = page.getByRole("button", { name: "Allow live work" });
    expect(allow.query()).toBeNull();
    // Another reason stays whatever the list says.
    await userEvent.click(page.getByRole("button", { name: "Put it live" }));
    await expect.element(page.getByRole("alert")).toHaveTextContent(other);
    expect(allow.query()).toBeNull();
    refusal = "Mac A may not put this computer's work live yet.";
    await userEvent.click(page.getByRole("button", { name: "Put it live" }));
    await expect.element(page.getByRole("alert")).toHaveTextContent(refusal);
    await userEvent.click(allow);
    await vi.waitFor(() => expect(app.saved).toEqual(["mac-a: Mac A < Mac B"]));
    const taking = having({ ...ON_A, takesFrom: [named(MAC_B, "Mac B")] });
    app.registry.ensureNode(serverEnvironment.settingsValueAtom(MAC_A)).setInitialValue(taking);
    await expect.element(allow).not.toBeInTheDocument();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    // The ticket's own computer may not know it yet, and refuses in the same words.
    await userEvent.click(page.getByRole("button", { name: "Put it live" }));
    await expect.element(page.getByRole("alert")).toHaveTextContent(refusal);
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
  ["another one is named", ON_B, [false]],
  ["none is named", null, [false]],
])("goes on behind a closed window only while %s", async (_when, choice, expected) => {
  const setRunsWhenClosed = vi.fn(async (_runs: boolean) => {});
  using _app = setup({ a: "connected", b: "connected" }, choice, choice, {
    desktop: { setRunsWhenClosed },
  });
  expect(setRunsWhenClosed.mock.calls.flat()).toEqual(expected);
});

it("takes no work from a computer that was removed from this app", async () => {
  using app = setup(
    { a: "connected", b: "connected", c: "backoff" },
    { ...ON_A, takesFrom: [named(MAC_B, "Mac B")] },
    ON_A,
    { desktop: { setRunsWhenClosed: async () => {} } },
  );
  const catalog = app.registry.ensureNode(environmentCatalog.catalogAtom);
  expect(app.saved).toEqual([]);
  catalog.setInitialValue(
    AsyncResult.map(catalog.value(), ({ entries, ...rest }) => ({
      ...rest,
      entries: new Map([...entries].filter(([id]) => id !== MAC_B)),
    })),
  );
  // The one that is off gets it later.
  await vi.waitFor(() => expect(app.registry.get(owedAtom)).toEqual(["mac-c"]));
  expect(app.saved).toEqual(["mac-a: Mac A"]);
});
