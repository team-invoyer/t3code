import { RegistryContext } from "@effect/atom-react";
import type {
  HarnessOwnerCard,
  HarnessSettingsCard,
  HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { environmentCatalog } from "~/connection/catalog";
import { steadyPresses } from "~/lib/steadyPresses";

import { act, render } from "../../../../test/render";
import { chosenComputerAtom, pickedComputerAtom } from "../computers";
import {
  actOnCardCommand,
  approveSettingsCommand,
  cardsOf,
  dismissNoticeCommand,
  itemsQuery,
  settingsCardsQuery,
} from "./harnessWaitingData";
import { WaitingPage } from "./WaitingPage";

const card = (ticketCode: string): HarnessOwnerCard => ({
  id: "card-1",
  threadId: "chat",
  ticketCode,
  createdAt: "2026-12-29T09:00:00.000Z",
  unconfirmedAt: null,
  proposal: {
    kind: "timeEntry",
    hours: 1.5,
    description: "Checked the widget.",
    chain: null,
    runningTotal: null,
  },
  seen: `seen ${ticketCode}`,
});
const settings: HarnessSettingsCard = {
  folder: "~/Code/shop",
  sources: [],
  seen: "seen settings",
  threadIds: [],
};
const notice: HarnessWaitingServerItem = {
  kind: "notice",
  id: "notice-1",
  title: "Every account is out of room",
  body: "",
  threadId: null,
  since: "2026-12-29T09:00:00.000Z",
};

/** Both computers hold the same kinds of things, some of them under the same id. */
function setup(
  phaseB: "connected" | "backoff" = "connected",
  suggested: ReadonlyArray<HarnessOwnerCard> = [],
) {
  const input = {};
  const told = AsyncResult.success;
  const registry = knownComputers({ a: "connected", b: phaseB }, [
    [cardsOf(MAC_A), told([card("ABC-1"), ...suggested])],
    [cardsOf(MAC_B), told([card("ABC-2"), ...suggested])],
    [actOnCardCommand.permissionAtom(MAC_A), true],
    [actOnCardCommand.permissionAtom(MAC_B), true],
    [settingsCardsQuery({ environmentId: MAC_A, input }), told([])],
    [settingsCardsQuery({ environmentId: MAC_B, input }), told([settings])],
    [itemsQuery({ environmentId: MAC_A, input }), told([notice])],
    [itemsQuery({ environmentId: MAC_B, input }), told([notice, { kind: "chromeDisconnected" }])],
    [pickedComputerAtom, null],
  ]);
  const ui = (
    <RegistryContext value={registry}>
      <WaitingPage />
    </RegistryContext>
  );
  return { ui, registry };
}
const row = (computer: string, text: string) =>
  page
    .elementLocator(document.body)
    .getByText(computer, { exact: true })
    .elements()
    .map((element) => element.closest<HTMLElement>("[data-harness-waiting-item]"))
    .find((element) => element?.textContent.includes(text))!;
const inRow = (computer: string, text: string, name: string) =>
  page.elementLocator(row(computer, text)).getByRole("button", { name, exact: true });
const targets = (spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }) =>
  spy.mock.calls.map(([, target]) => target as { environmentId: string; input: object });

describe("Waiting on you with several computers", () => {
  it("takes away what a computer no longer lets this device read, also from an open dialog", async () => {
    const { ui, registry } = setup();
    await using _screen = await render(ui);
    await userEvent.click(inRow("Mac B", "ABC-2", "Review entry"));
    const text = page.getByRole("dialog").getByText("Checked the widget.");
    await expect.element(text).toBeVisible();
    const read = registry.ensureNode(cardsOf(MAC_B));
    const fails = (error: Error) =>
      act(() =>
        read.setInitialValue(
          AsyncResult.failureWithPrevious(Cause.fail(error) as never, {
            previous: Option.some(read.value()),
          }),
        ),
      );
    await fails(new Error("The connection closed."));
    await expect.element(text).toBeVisible();
    await fails(
      new EnvironmentAuthorizationError({ message: "No.", requiredScope: "orchestration:read" }),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("ABC-2");
    expect(document.body.textContent).toContain("ABC-1");
  });

  it("sends each click to the computer of its row", async () => {
    using onCard = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
    using approve = vi
      .spyOn(approveSettingsCommand, "run")
      .mockReturnValue(Effect.succeed("done") as never);
    using dismiss = vi
      .spyOn(dismissNoticeCommand, "run")
      .mockReturnValue(Effect.undefined as never);
    await using _screen = await render(setup().ui);
    await expect.element(page.getByText("Mac B", { exact: true }).first()).toBeVisible();

    await userEvent.click(inRow("Mac B", "out of room", "Dismiss"));
    await vi.waitFor(() =>
      expect(targets(dismiss)).toEqual([{ environmentId: MAC_B, input: { id: "notice-1" } }]),
    );

    await userEvent.click(inRow("Mac B", "ABC-2", "Review entry"));
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Book 1.5h" }));
    await vi.waitFor(() =>
      expect(targets(onCard)).toEqual([
        { environmentId: MAC_B, input: { id: "card-1", action: "accept", seen: "seen ABC-2" } },
      ]),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(inRow("Mac B", "~/Code/shop", "Review settings"));
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Approve settings" }),
    );
    await vi.waitFor(() =>
      expect(targets(approve)).toEqual([
        { environmentId: MAC_B, input: { folder: "~/Code/shop", seen: "seen settings" } },
      ]),
    );
  });

  it("dismisses nothing with a press that was meant for what stood there before", async () => {
    using dismiss = vi
      .spyOn(dismissNoticeCommand, "run")
      .mockReturnValue(Effect.undefined as never);
    using onCard = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
    await using _screen = await render(setup().ui);
    await expect.element(page.getByText("Mac B", { exact: true }).first()).toBeVisible();
    using _steady = {
      [Symbol.dispose]: () => void Object.assign(steadyPresses, { isWaiting: false }),
    };
    steadyPresses.isWaiting = true;
    await userEvent.click(inRow("Mac B", "out of room", "Dismiss"));
    steadyPresses.isWaiting = false;
    await userEvent.click(inRow("Mac B", "ABC-2", "Review entry"));
    const drop = page.getByRole("dialog").getByRole("button", { name: "Dismiss" });
    await expect.element(drop).toBeVisible();
    steadyPresses.isWaiting = true;
    await userEvent.click(drop);
    expect(dismiss).not.toHaveBeenCalled();
    expect(onCard).not.toHaveBeenCalled();
  });

  it.each([
    ["its cards", () => cardsOf(MAC_B)],
    ["its folders", () => settingsCardsQuery({ environmentId: MAC_B, input: {} })],
    ["its notices", () => itemsQuery({ environmentId: MAC_B, input: {} })],
  ])("closes the dialog of a computer that refuses to tell %s, or is removed", async (_, query) => {
    const refused = new EnvironmentAuthorizationError({
      message: "No.",
      requiredScope: "orchestration:read",
    });
    const { ui, registry } = setup();
    await using _screen = await render(ui);
    const dialog = page.getByRole("dialog");
    const review = () => userEvent.click(inRow("Mac B", "ABC-2", "Review entry"));
    await review();
    await expect.element(dialog).toBeVisible();
    const catalog = registry.ensureNode(environmentCatalog.catalogAtom);
    const all = catalog.value();
    const paired = (ids: ReadonlyArray<string>) =>
      act(() =>
        catalog.setInitialValue(
          AsyncResult.map(all, ({ entries, ...rest }) => ({
            ...rest,
            entries: new Map([...entries].filter(([id]) => ids.includes(id))),
          })),
        ),
      );
    await paired([MAC_A]);
    await expect.element(dialog).not.toBeInTheDocument();
    await paired([MAC_A, MAC_B]);
    await expect.element(dialog).toBeVisible();
    await act(() =>
      registry
        .ensureNode(query() as ReturnType<typeof cardsOf>)
        .setInitialValue(AsyncResult.failure(Cause.fail(refused)) as never),
    );
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("opens the settings of the computer that needs a hand", async () => {
    const { ui, registry } = setup();
    await using screen = await render(ui);
    await expect.element(page.getByText("Mac B", { exact: true }).first()).toBeVisible();
    await userEvent.click(inRow("Mac B", "Chrome not connected", "Open settings"));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/harness/settings"),
    );
    expect(registry.get(chosenComputerAtom)).toBe(MAC_B);
  });

  const idea = (id: string, title: string, rest: Partial<HarnessOwnerCard> = {}) => ({
    ...card("ABC-3"),
    id,
    proposal: {
      kind: "session" as const,
      title,
      why: "It is slow.",
      prompt: "Look at the query.",
      place: "newTicket" as const,
      project: { id: 1, name: "Shop" },
      repository: null,
    },
    seen: `seen ${id}`,
    startsAt: "row" as const,
    ...rest,
  });
  const ideas = (title: string) => page.getByRole("button", { name: title, exact: true });

  it("lists suggestions apart, beside the count, and starts one on its own computer", async () => {
    using onCard = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
    await using _screen = await render(
      setup("connected", [
        idea("open", "Speed up the list"),
        idea("aside", "For the morning", { asideUntil: "2099-01-01T07:00:00.000Z" }),
        idea("started", "Runs already", { started: { code: "ABC-9", threadId: "chat-9" } }),
      ]).ui,
    );
    await expect.element(page.getByText("Suggested 2", { exact: true })).toBeVisible();
    // The heading counts what the owner has to do, never an idea.
    expect(page.getByRole("heading", { level: 2 }).element().textContent).not.toMatch(/\d/u);
    expect(ideas("Speed up the list").elements()).toHaveLength(2);
    expect(page.getByText("Runs already").elements()).toHaveLength(0);
    expect(ideas("For the morning").elements()).toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: "2 put aside" }));
    expect(ideas("For the morning").elements()).toHaveLength(2);

    const onB = ideas("Speed up the list")
      .elements()
      .map((element) => element.closest<HTMLElement>("[data-harness-suggestion]")!)
      .find((element) => element.textContent.includes("Mac B"))!;
    expect(onB.textContent).toContain("from ABC-3 · new ticket");
    await userEvent.click(page.elementLocator(onB).getByRole("button", { name: "Start" }));
    await vi.waitFor(() =>
      expect(targets(onCard)).toEqual([
        { environmentId: MAC_B, input: { id: "open", action: "accept", seen: "seen open" } },
      ]),
    );
    await userEvent.click(page.getByText("Suggested 2", { exact: true }));
    expect(page.getByText("ABC-1", { exact: true }).query()).toBeNull();
  });

  it("starts one that needs it only from its whole brief", async () => {
    using onCard = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
    await using _screen = await render(
      setup("backoff", [idea("open", "Speed up the list", { startsAt: "view", worksOn: "shop" })])
        .ui,
    );
    await userEvent.click(page.getByRole("button", { name: "Start" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Look at the query.")).toBeVisible();
    expect(targets(onCard)).toEqual([]);
    await userEvent.click(dialog.getByRole("button", { name: "Start" }));
    await vi.waitFor(() =>
      expect(targets(onCard)).toEqual([
        {
          environmentId: MAC_A,
          input: { id: "open", action: "accept", seen: "seen open", seenBrief: true },
        },
      ]),
    );
  });

  it("names a computer that is off in one line at the end, and lists none of its things", async () => {
    await using screen = await render(setup("backoff").ui);
    await expect.element(page.getByText("ABC-1", { exact: true })).toBeVisible();
    expect(page.getByText("ABC-2", { exact: true }).query()).toBeNull();
    const text = screen.container.textContent;
    const line = "Mac B is not connected, so more may wait there.";
    expect(text.split(line)).toHaveLength(2);
    expect(text.endsWith(line)).toBe(true);
  });
});
