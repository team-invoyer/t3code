import { RegistryContext } from "@effect/atom-react";
import { localIsoDate } from "@t3tools/client-runtime/harness/ticket-groups";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { act, render } from "../../../../test/render";
import { TicketsPage } from "../tickets/TicketsPage";
import { ticketsTodayQuery } from "../tickets/ticketsQuery";
import { TodayPage } from "../today/TodayPage";
import { HarnessSourceProvider, type HarnessSource } from "../tools/harnessSource";
import { mockHarnessSource } from "../../../../test/harnessSource";
import { PartsPage, PartsView, type PartsViewProps } from "./PartsScreen";

function ticket(code: string, stage: number): TicketSummary {
  return {
    code,
    title: `${code} title`,
    stage,
    stageLabel: null,
    blockedReason: null,
    project: null,
    severityLabel: null,
    dailyStatusLabel: null,
    finished: false,
  };
}

const TICKETS = [ticket("NEW-1", 2), ticket("FIVE-1", 5), ticket("SIX-1", 6), ticket("BLK-1", 13)];

const confirm = (...codes: string[]) =>
  TICKETS.map((t) => ({ ...t, authorizationConfirmed: codes.includes(t.code) }));

function view(source: Partial<HarnessSource>, props: Partial<PartsViewProps> = {}) {
  return (
    <HarnessSourceProvider source={{ ...mockHarnessSource, ...source }}>
      <PartsView part="brainstorm" tickets={TICKETS} failure={null} steps={new Map()} {...props} />
    </HarnessSourceProvider>
  );
}

const listed = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-harness-part-ticket]")].map(
    (row) => row.dataset.harnessPartTicket,
  );

const unknown = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-harness-missing-start="unknown"]')].map(
    (hint) => hint.closest<HTMLElement>("[data-harness-part-ticket]")?.dataset.harnessPartTicket,
  );

describe("Part pages", () => {
  it("asks for the coordinators again once a computer connects", async () => {
    const registry = AtomRegistry.make();
    const connectionsAtom = Atom.make({ connected: "", connecting: true });
    const coordinators: HarnessSource["coordinators"] = () =>
      registry.get(connectionsAtom).connected === ""
        ? Promise.reject(new Error("Mac A is not connected."))
        : Promise.resolve([{ code: "NEW-1", threadId: "t-1", state: "working" }]);
    await using _screen = await render(
      <RegistryContext value={registry}>{view({ connectionsAtom, coordinators })}</RegistryContext>,
    );
    await expect.element(page.getByRole("button", { name: "Start NEW-1" })).toBeVisible();
    await act(() => registry.set(connectionsAtom, { connected: "a", connecting: false }));
    await expect.element(page.getByRole("button", { name: "Continue NEW-1" })).toBeVisible();
  });

  it("routes a stage 5 ticket by its coding-start confirmation", async () => {
    const coordinators = () => Promise.resolve([]);
    await using screen = await render(view({ coordinators }));
    await expect.element(page.getByText("FIVE-1", { exact: true })).toBeVisible();
    // Stages 5–8 without a recorded confirmation go back to Brainstorm.
    expect(listed(screen.container)).toEqual(["NEW-1", "FIVE-1", "SIX-1"]);
    // Their handoffs were not read: unknown, so Part 1 marks them.
    expect(unknown(screen.container)).toEqual(["FIVE-1", "SIX-1"]);

    await screen.rerender(view({ coordinators }, { tickets: confirm("FIVE-1") }));
    await expect.element(page.getByText("NEW-1", { exact: true })).toBeVisible();
    expect(listed(screen.container)).toEqual(["NEW-1", "SIX-1"]);
    // Read and not confirmed: the row says why it stands here.
    expect(unknown(screen.container)).toEqual([]);
    const row = screen.container.querySelector('[data-harness-part-ticket="SIX-1"]')!;
    expect(row.textContent).toContain("no coding start");
    expect(
      screen.container.querySelector('[data-harness-part-ticket="NEW-1"]')!.textContent,
    ).not.toContain("coding start");

    await screen.rerender(
      view({ coordinators }, { part: "coding", tickets: confirm("FIVE-1", "SIX-1") }),
    );
    await expect.element(page.getByText("SIX-1", { exact: true })).toBeVisible();
    expect(listed(screen.container)).toEqual(["FIVE-1", "SIX-1"]);

    await screen.rerender(view({ coordinators }, { part: "blocked" }));
    await expect.element(page.getByText("BLK-1", { exact: true })).toBeVisible();
    expect(listed(screen.container)).toEqual(["BLK-1"]);
  });

  it("marks a ticket listed for its open session, also beside a long title", async () => {
    const long = "A ticket title that is much longer than the room a narrow window leaves for it";
    const tickets = [
      ticket("NEW-1", 2),
      { ...ticket("OPEN-1", 2), planned: false },
      { ...ticket("OPEN-2", 3), title: long, planned: false },
    ];
    await using screen = await render(view({}, { tickets }));
    await expect.element(page.getByText("Not planned today").first()).toBeVisible();
    const marks = [...screen.container.querySelectorAll<HTMLElement>("[data-harness-unplanned]")];
    const row = (mark: HTMLElement) => mark.closest<HTMLElement>("[data-harness-part-ticket]")!;
    expect(marks.map((mark) => row(mark).dataset.harnessPartTicket)).toEqual(["OPEN-1", "OPEN-2"]);
    const { innerWidth, innerHeight } = window;
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
    };
    await page.viewport(1100, 700);
    const mark = marks[1]!;
    // The long title gives way, never the mark.
    expect(mark.getBoundingClientRect().right).toBeLessThanOrEqual(
      mark.parentElement!.getBoundingClientRect().right,
    );

    await screen.rerender(view({}, { tickets, part: "coding" }));
    await expect.element(page.getByText("No tickets")).toBeVisible();
  });

  it("lists open sessions' tickets on Today and the Part pages, not on the dated Tickets page", async () => {
    const environmentId = EnvironmentId.make("environment-test");
    // The minute the pages themselves read.
    const date = localIsoDate(Date.parse(`${minuteTick.getSnapshot()}:00Z`));
    const planned = [ticket("NEW-1", 2)];
    const withOpen = [...planned, { ...ticket("OPEN-1", 2), planned: false }];
    for (const { ui, shown } of [
      { ui: <PartsPage part="brainstorm" />, shown: true },
      { ui: <TodayPage />, shown: true },
      { ui: <TicketsPage />, shown: false },
    ]) {
      const registry = AtomRegistry.make({
        initialValues: [
          Atom.initialValue(primaryEnvironmentIdAtom, environmentId),
          Atom.initialValue(
            ticketsTodayQuery({ environmentId, input: { date } }),
            AsyncResult.success(planned),
          ),
          Atom.initialValue(
            ticketsTodayQuery({ environmentId, input: { date, withOpen: true } }),
            AsyncResult.success(withOpen),
          ),
        ],
      });
      await using screen = await render(
        <RegistryContext value={registry}>
          <HarnessSourceProvider source={mockHarnessSource}>{ui}</HarnessSourceProvider>
        </RegistryContext>,
      );
      await expect.element(page.getByText("NEW-1", { exact: true })).toBeVisible();
      expect(screen.container.textContent.includes("OPEN-1")).toBe(shown);
    }
  });

  it("labels Start or Continue from the coordinators and opens the session once", async () => {
    let finish: (value: { threadId: string; reopened: boolean }) => void = () => {};
    const continueSession = vi.fn(
      () =>
        new Promise<{ threadId: string; reopened: boolean }>((resolve) => {
          finish = resolve;
        }),
    );
    const coordinators = vi.fn(() =>
      Promise.resolve([{ code: "FIVE-1", threadId: "thread-five", state: "waiting" as const }]),
    );
    const openSession = vi.fn();
    await using _screen = await render(
      view({ coordinators, continueSession, openSession }, { part: "brainstorm" }),
    );
    const resume = page.getByRole("button", { name: "Continue FIVE-1" });
    await expect.element(resume).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start NEW-1" })).toBeVisible();
    const readsBefore = coordinators.mock.calls.length;

    await userEvent.dblClick(resume);
    await expect.element(resume).toBeDisabled();
    expect(continueSession).toHaveBeenCalledTimes(1);
    expect(continueSession).toHaveBeenCalledWith("FIVE-1");
    expect(openSession).not.toHaveBeenCalled();

    finish({ threadId: "thread-five", reopened: true });
    await vi.waitFor(() => expect(openSession).toHaveBeenCalledWith("thread-five"));
    await expect.element(resume).toBeEnabled();
    expect(coordinators.mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it("only opens the chat of a ticket that is verified live, and still lists it", async () => {
    const coordinators = () =>
      Promise.resolve([
        { code: "SHIP-1", threadId: "thread-ship", state: "waiting" as const },
        { code: "LIVE-1", threadId: "thread-live", state: "waiting" as const },
      ]);
    const continueSession = vi.fn(mockHarnessSource.continueSession);
    const openSession = vi.fn();
    await using screen = await render(
      view(
        { coordinators, continueSession, openSession },
        { part: "testing", tickets: [ticket("SHIP-1", 11), ticket("LIVE-1", 12)] },
      ),
    );
    await expect.element(page.getByRole("button", { name: "Continue SHIP-1" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Open chat LIVE-1" }));
    expect(openSession).toHaveBeenCalledWith("thread-live");
    expect(continueSession).not.toHaveBeenCalled();
    expect(listed(screen.container)).toEqual(["SHIP-1", "LIVE-1"]);
  });

  it("reads the coordinators again when the window regains focus", async () => {
    const coordinators = vi.fn(() => Promise.resolve([]));
    await using _screen = await render(view({ coordinators }));
    await expect.element(page.getByRole("button", { name: "Start NEW-1" })).toBeVisible();
    const before = coordinators.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(coordinators.mock.calls.length).toBe(before + 1));
  });
});
