import type { TicketSummary } from "@t3tools/contracts/tickets";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { TicketsView, type TicketsViewProps } from "./TicketsView";

function ticket(code: string, overrides: Partial<TicketSummary> = {}): TicketSummary {
  return {
    code,
    title: `${code} title`,
    stage: 6,
    stageLabel: "In development",
    blockedReason: null,
    project: { id: 1, name: "acme" },
    severityLabel: "Sev 2",
    dailyStatusLabel: "Planned",
    finished: false,
    ...overrides,
  };
}

const TICKETS: ReadonlyArray<TicketSummary> = [
  ticket("ABC-001", { severityLabel: "Sev 3" }),
  ticket("GHI-008", { severityLabel: "Sev E" }),
  ticket("OPQ-042", { severityLabel: "Sev 1", stage: 13, stageLabel: "Blocked" }),
  ticket("DEF-2497", { finished: true, dailyStatusLabel: "Done", stage: 12 }),
  ticket("EFG-071", { severityLabel: "Sev E", dailyStatusLabel: "Failed" }),
  ticket("WXYZ-121"),
  ticket("OLD-001", { severityLabel: null }),
];

function props(overrides: Partial<TicketsViewProps> = {}): TicketsViewProps {
  return {
    date: "2026-12-18",
    today: "2026-12-18",
    tickets: TICKETS,
    failure: null,
    syncedAt: Date.parse("2026-12-18T09:12:00"),
    onDateChange: () => {},
    onRefresh: () => {},
    ...overrides,
  };
}

const rowCodes = (container: HTMLElement, selector: string) =>
  [...container.querySelectorAll<HTMLElement>(selector)].map(
    (row) => row.dataset.harnessTicket ?? row.dataset.harnessSeverity,
  );

describe("Tickets", () => {
  it("groups today's tickets by severity in Invoyer's order", async () => {
    await using screen = await render(<TicketsView {...props()} />);
    await expect.element(page.getByText("OPQ-042")).toBeVisible();
    expect(rowCodes(screen.container, "[data-harness-severity]")).toEqual([
      "Sev 1",
      "Sev 2",
      "Sev 3",
      "Sev E",
      "",
    ]);
    const sev2 = screen.container.querySelector('[data-harness-severity="Sev 2"]')!;
    expect(rowCodes(sev2 as HTMLElement, "[data-harness-ticket]")).toEqual([
      "DEF-2497",
      "WXYZ-121",
    ]);
    expect(screen.container.querySelector("[data-harness-totals]")?.textContent).toBe(
      "5 open1 done1 failed",
    );
  });

  it("dims what is done or failed, and says of the rest only what is more than planned", async () => {
    await using screen = await render(<TicketsView {...props()} />);
    const done = screen.container.querySelector('[data-harness-ticket="DEF-2497"]')!;
    const failed = screen.container.querySelector('[data-harness-ticket="EFG-071"]')!;
    const open = screen.container.querySelector('[data-harness-ticket="WXYZ-121"]')!;
    expect(done.getAttribute("data-state")).toBe("done");
    expect(failed.getAttribute("data-state")).toBe("failed");
    expect(getComputedStyle(done).opacity).toBe("0.5");
    expect(getComputedStyle(failed).opacity).toBe("0.5");
    expect(getComputedStyle(open).opacity).toBe("1");
    expect(open.querySelector("a")?.getAttribute("href")).toBe("/tickets/WXYZ-121");
    expect(done.textContent).toContain("Done");
    expect(failed.textContent).toContain("Failed");
    expect(screen.container.textContent).not.toContain("Planned");
  });

  it("locks the date switcher behind the offline banner and keeps the last list", async () => {
    const onDateChange = vi.fn();
    const onRefresh = vi.fn();
    await using screen = await render(<TicketsView {...props({ onDateChange, onRefresh })} />);
    await userEvent.click(page.getByRole("button", { name: "Next day" }));
    expect(onDateChange).toHaveBeenLastCalledWith("2026-12-19");

    await screen.rerender(
      <TicketsView
        {...props({
          date: "2026-12-17",
          onDateChange,
          onRefresh,
          failure: { unreachable: true, message: "timed out" },
        })}
      />,
    );
    await expect.element(page.getByRole("alert").getByText("Invoyer unreachable")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Previous day" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Next day" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Today", exact: true })).toBeDisabled();
    expect(screen.container.querySelectorAll("[data-harness-ticket]")).toHaveLength(7);

    await userEvent.click(page.getByRole("button", { name: "Retry now" }));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onDateChange).toHaveBeenCalledOnce();
  });

  it("says when the offline list was synced in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      const failure = { unreachable: true, message: "timed out" };
      await using screen = await render(<TicketsView {...props({ failure })} />);
      return /The list is from .*?M?(?=\.)/.exec(screen.container.textContent ?? "")?.[0];
    }));

  it("shows the empty day without totals or table", async () => {
    await using screen = await render(<TicketsView {...props({ tickets: [] })} />);
    await expect.element(page.getByText("Nothing planned")).toBeVisible();
    expect(screen.container.querySelector("[data-harness-totals]")).toBeNull();
    expect(screen.container.querySelector("[data-harness-ticket-table]")).toBeNull();
  });
});
