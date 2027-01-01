import { RegistryContext } from "@effect/atom-react";
import type { StartChoice, TicketHome } from "@t3tools/client-runtime/harness/computers";
import { minuteTick } from "@t3tools/client-runtime/clock";
import type { ChatSteps } from "@t3tools/client-runtime/harness/next-steps";
import { localIsoDate } from "@t3tools/client-runtime/harness/ticket-groups";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTicketCoordinator } from "@t3tools/contracts/harnessTools";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { TicketError, type TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";

import { chatStep } from "../../../../test/chatSteps";
import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { chatStepsAtom } from "../steps/nextSteps";
import { HarnessSourceError, HarnessSourceProvider } from "../tools/harnessSource";
import { mockHarnessSource } from "../../../../test/harnessSource";
import { TicketSessionButton } from "./TicketSessionButton";
import { TicketsPage } from "./TicketsPage";
import { ticketsTodayQuery } from "./ticketsQuery";

const CODE = "ABC-160";
const macA = { environmentId: MAC_A, name: "Mac A", connected: true, isOwn: true };
const macB = { environmentId: MAC_B, name: "Mac B", connected: true, isOwn: true };
const ready = (computer: typeof macA): StartChoice => ({
  kind: "ready",
  computer,
  folder: "~/shop",
});
const NONE: TicketHome = { kind: "none" };

/** The ticket's button with two computers known, and what it did. */
function setup({
  home = NONE,
  choices = [ready(macA), ready(macB)],
  connectedB = true,
  onlyA = false,
  lastUsed = null as EnvironmentId | null,
  start = async (_code: string, _on?: EnvironmentId) => ({ threadId: "chat-1", reopened: false }),
  coordinator = null,
  steps = new Map(),
}: {
  readonly coordinator?: HarnessTicketCoordinator | null;
  readonly steps?: ChatSteps;
  readonly home?: TicketHome | null;
  readonly choices?: ReadonlyArray<StartChoice> | null;
  readonly connectedB?: boolean;
  readonly onlyA?: boolean;
  readonly lastUsed?: EnvironmentId | null;
  readonly start?: (
    code: string,
    on?: EnvironmentId,
  ) => Promise<{ readonly threadId: string; readonly reopened: boolean }>;
} = {}) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, lastSessionEnvironmentId: lastUsed });
  const continueSession = vi.fn(start);
  const openSession = vi.fn();
  const homeAtom = Atom.make(home);
  const choicesAtom = Atom.make(choices);
  const source = {
    ...mockHarnessSource,
    continueSession,
    openSession,
    ticketHomeAtom: () => homeAtom,
    startChoicesAtom: () => choicesAtom,
  };
  const registry = knownComputers(
    { a: "connected", ...(onlyA ? {} : { b: connectedB ? "connected" : "backoff" }) },
    [[chatStepsAtom, steps]],
  );
  const ui = (
    <RegistryContext value={registry}>
      <HarnessSourceProvider source={source}>
        <TicketSessionButton
          code={CODE}
          coordinator={coordinator}
          onDone={() => {}}
          finished={false}
        />
      </HarnessSourceProvider>
    </RegistryContext>
  );
  return { ui, continueSession, openSession };
}
const button = (name: string) => page.getByRole("button", { name, exact: true });
const computer = (name: RegExp) => page.getByRole("radio", { name });

it("keeps asking on Tickets when this computer's connection drops", async () => {
  const date = localIsoDate(Date.parse(`${minuteTick.getSnapshot()}:00Z`));
  const plan = (environmentId: EnvironmentId) =>
    ticketsTodayQuery({ environmentId, input: { date } });
  const listed: TicketSummary = {
    code: CODE,
    title: "Import the delivery times",
    stage: 2,
    stageLabel: null,
    blockedReason: null,
    project: null,
    severityLabel: null,
    dailyStatusLabel: null,
    finished: false,
  };
  const homeAtom = Atom.make(NONE);
  const choicesAtom = Atom.make([ready(macA), ready(macB)]);
  const source = {
    ...mockHarnessSource,
    ticketHomeAtom: () => homeAtom,
    startChoicesAtom: () => choicesAtom,
  };
  const tickets = (registry: ReturnType<typeof knownComputers>) => (
    <RegistryContext value={registry}>
      <HarnessSourceProvider source={source}>
        <TicketsPage />
      </HarnessSourceProvider>
    </RegistryContext>
  );
  const read = AsyncResult.success([listed]);
  await using screen = await render(
    tickets(knownComputers({ a: "connected", b: "connected" }, [[plan(MAC_A), read]])),
  );
  await userEvent.click(button(`Start ${CODE}`));
  const dialog = page.getByRole("dialog", { name: `Where should ${CODE} run?` });
  await expect.element(dialog).toBeVisible();

  // Mac B is asked now and has not answered yet.
  const asked = AsyncResult.initial(true);
  await screen.rerender(
    tickets(
      knownComputers({ a: "backoff", b: "connected" }, [
        [plan(MAC_A), read],
        [plan(MAC_B), asked],
      ]),
    ),
  );
  expect(dialog.elements()).toHaveLength(1);
  // What Mac B says counts as soon as it has.
  await screen.rerender(
    tickets(
      knownComputers({ a: "backoff", b: "connected" }, [
        [plan(MAC_A), read],
        [plan(MAC_B), AsyncResult.success([{ ...listed, title: "As Mac B reads it" }])],
      ]),
    ),
  );
  expect(dialog.elements()).toHaveLength(1);
  await expect.element(page.getByText("As Mac B reads it")).toBeInTheDocument();

  // One that refuses shows no list from before.
  const refusal = new TicketError({
    operation: "today",
    reason: "unauthenticated",
    detail: "No token here.",
  });
  await screen.rerender(
    tickets(
      knownComputers({ a: "connected" }, [
        [
          plan(MAC_A),
          AsyncResult.failureWithPrevious(Cause.fail(refusal), { previous: Option.some(read) }),
        ],
      ]),
    ),
  );
  await expect.element(page.getByText("No token here.", { exact: false })).toBeVisible();
  expect(page.getByText(listed.title).query()).toBeNull();
});

describe("starting a ticket with several computers", () => {
  it("opens the chat where the ticket is, and starts nothing", async () => {
    const threadId = "chat-b" as ThreadId;
    const { ui, continueSession, openSession } = setup({
      home: { kind: "on", computer: macB, threadId },
    });
    await using _screen = await render(ui);
    await userEvent.click(button("Open on Mac B ABC-160"));
    expect(openSession.mock.calls).toEqual([["chat-b", MAC_B]]);
    expect(continueSession).not.toHaveBeenCalled();
  });

  it.each([
    ["several computers", MAC_A, false, "Open chat"],
    ["the chat on another one", MAC_B, false, "Open on Mac B"],
    ["one computer", MAC_A, true, "Open chat"],
  ])("only opens a chat that waits for another computer: %s", async (_when, on, onlyA, label) => {
    const threadId = "chat" as ThreadId;
    const step = chatStep(threadId, {
      kind: "none",
      recap: null,
      reportsTo: null,
      waitsFor: { computer: "Mac B", running: true },
    });
    const { ui, continueSession, openSession } = setup({
      onlyA,
      home: { kind: "on", computer: on === MAC_A ? macA : macB, threadId },
      coordinator: { code: CODE, threadId, state: "idle" },
      steps: new Map([[threadKey({ environmentId: on, threadId }), step]]),
    });
    await using _screen = await render(ui);
    const open = button(`${label} ${CODE}`);
    await expect.element(open).toBeVisible();
    expect(open.element().className).not.toContain("bg-primary");
    await userEvent.click(open);
    expect(openSession.mock.calls).toEqual([["chat", ...(onlyA ? [] : [on])]]);
    expect(continueSession).not.toHaveBeenCalled();
  });

  it("starts at once with only one, as there is nothing to pick", async () => {
    const { ui, continueSession, openSession } = setup({ onlyA: true });
    await using _screen = await render(ui);
    await userEvent.click(button("Start ABC-160"));
    await vi.waitFor(() => expect(openSession.mock.calls).toEqual([["chat-1"]]));
    expect(continueSession.mock.calls).toEqual([[CODE]]);
  });

  it("waits until every computer said whether it has the ticket", async () => {
    await using _screen = await render(setup({ home: null }).ui);
    await expect.element(button("Start ABC-160")).toBeDisabled();
  });

  it("asks where, starts there once and remembers it", async () => {
    let finish = (_: { threadId: string; reopened: boolean }) => {};
    const { ui, continueSession, openSession } = setup({
      start: () => new Promise((resolve) => (finish = resolve)),
    });
    await using _screen = await render(ui);
    await userEvent.click(button("Start ABC-160"));
    const start = page.getByRole("dialog").getByRole("button", { name: "Start", exact: true });
    // Two are ready and none was used before: the owner picks.
    await expect.element(start).toBeDisabled();
    expect(continueSession).not.toHaveBeenCalled();
    await userEvent.click(page.getByText("Mac B", { exact: true }));
    await userEvent.dblClick(start);
    expect(continueSession.mock.calls).toEqual([[CODE, MAC_B]]);
    finish({ threadId: "chat-1", reopened: false });
    await vi.waitFor(() => expect(openSession.mock.calls).toEqual([["chat-1", MAC_B]]));
    expect(getClientSettings().lastSessionEnvironmentId).toBe(MAC_B);
  });

  it("offers the last used computer first", async () => {
    const { ui, continueSession } = setup({ lastUsed: MAC_B });
    await using _screen = await render(ui);
    await userEvent.click(button("Start ABC-160"));
    await expect.element(computer(/Mac B/)).toBeChecked();
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Start" }));
    expect(continueSession.mock.calls).toEqual([[CODE, MAC_B]]);
  });

  it.each([
    [false, "Mac B is not connected and may already have this ticket."],
    [true, "Mac B did not answer and may already have this ticket."],
  ])(
    "lets the owner decide while Mac B may have the ticket (connected: %s)",
    async (connected, text) => {
      const { ui, continueSession } = setup({
        home: { kind: "unsure", notConnected: [{ ...macB, connected }] },
        connectedB: connected,
        choices: [ready(macA), { kind: "notConnected", computer: { ...macB, connected } }],
      });
      await using _screen = await render(ui);
      await userEvent.click(button("Start ABC-160"));
      await expect.element(page.getByText(text)).toBeVisible();
      await expect.element(computer(/Mac B/)).toBeDisabled();
      await expect
        .element(page.getByRole("dialog").getByRole("button", { name: "Start", exact: true }))
        .toBeDisabled();
      await userEvent.click(button("Start here anyway"));
      expect(continueSession.mock.calls).toEqual([[CODE, MAC_A]]);
    },
  );

  it("says why a computer can't start it", async () => {
    const { ui } = setup({
      choices: [
        { kind: "noFolder", computer: macA },
        { kind: "failed", computer: macB, detail: "The Claude rules are missing." },
      ],
    });
    await using _screen = await render(ui);
    await userEvent.click(button("Start ABC-160"));
    await expect.element(page.getByText("No folder for this project")).toBeVisible();
    await expect.element(page.getByText("The Claude rules are missing.")).toBeVisible();
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: "Start" }))
      .toBeDisabled();
  });

  it("a start without an answer may be at work: another computer needs the owner's word", async () => {
    const { ui, continueSession } = setup({
      lastUsed: MAC_B,
      start: async () => {
        throw new HarnessSourceError("no-answer", "The connection closed.");
      },
    });
    await using _screen = await render(ui);
    await userEvent.click(button("Start ABC-160"));
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Start" }));
    await expect.element(page.getByText("The connection closed.")).toBeVisible();
    await userEvent.click(page.getByText("Mac A", { exact: true }));
    await expect
      .element(page.getByText("Mac B did not answer and may already have this ticket."))
      .toBeVisible();
    await expect.element(button("Start here anyway")).toBeVisible();
    expect(continueSession).toHaveBeenCalledTimes(1);
  });
});
