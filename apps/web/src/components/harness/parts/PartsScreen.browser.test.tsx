import type { TicketSummary } from "@t3tools/contracts/tickets";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { HarnessSourceProvider, type HarnessSource } from "../tools/harnessSource";
import { mockHarnessSource } from "../tools/mockHarnessSource";
import { PartsView, type PartsViewProps } from "./PartsScreen";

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
      <PartsView part="brainstorm" tickets={TICKETS} failure={null} {...props} />
    </HarnessSourceProvider>
  );
}

const listed = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-harness-part-ticket]")].map(
    (row) => row.dataset.harnessPartTicket,
  );

const unknown = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-harness-confirmation-unknown]")].map(
    (hint) => hint.closest<HTMLElement>("[data-harness-part-ticket]")?.dataset.harnessPartTicket,
  );

describe("Part pages", () => {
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
    // Read and not confirmed: no mark.
    expect(unknown(screen.container)).toEqual([]);

    await screen.rerender(
      view({ coordinators }, { part: "coding", tickets: confirm("FIVE-1", "SIX-1") }),
    );
    await expect.element(page.getByText("SIX-1", { exact: true })).toBeVisible();
    expect(listed(screen.container)).toEqual(["FIVE-1", "SIX-1"]);

    await screen.rerender(view({ coordinators }, { part: "blocked" }));
    await expect.element(page.getByText("BLK-1", { exact: true })).toBeVisible();
    expect(listed(screen.container)).toEqual(["BLK-1"]);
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
    await using screen = await render(
      view({ coordinators, continueSession, openSession }, { part: "brainstorm" }),
    );
    const resume = page.getByRole("button", { name: "Continue FIVE-1" });
    await expect.element(resume).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start NEW-1" })).toBeVisible();
    expect(
      screen.container.querySelector(
        '[data-harness-part-ticket="FIVE-1"] [data-harness-coordinator-state]',
      )?.textContent,
    ).toBe("Waiting on you");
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

  it("reads the coordinators again when the window regains focus", async () => {
    const coordinators = vi.fn(() => Promise.resolve([]));
    await using _screen = await render(view({ coordinators }));
    await expect.element(page.getByRole("button", { name: "Start NEW-1" })).toBeVisible();
    const before = coordinators.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(coordinators.mock.calls.length).toBe(before + 1));
  });
});
