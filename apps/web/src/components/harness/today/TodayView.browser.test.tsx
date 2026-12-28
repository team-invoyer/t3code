import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { makeThreadFixture } from "~/test-fixtures";

import { chatStep } from "../../../../test/chatSteps";
import { render } from "../../../../test/render";
import type { ChatAtStep } from "../steps/nextSteps";
import type { TodaySession } from "./todayModel";
import { TodayView, type TodayViewProps } from "./TodayView";

const environmentId = "env-1" as EnvironmentId;

const chat = (id: string, code: string, step: HarnessNextStep): ChatAtStep => ({
  shell: {
    ...makeThreadFixture({ id: ThreadId.make(id), environmentId, title: `${code} coordinator` }),
    issues: [{ tracker: "invoyer", key: code, displayKey: code } as ThreadIssueLink],
  },
  chat: chatStep(id, step),
});
const CHATS = [
  chat("t-1", "KAS-042", { kind: "request", request: "questions", questions: 2, signoff: null }),
  chat("t-2", "NORD-121", { kind: "stage", stage: 4, stageLabel: null, failed: false, note: null }),
];

const SESSIONS: ReadonlyArray<TodaySession> = [
  {
    environmentId,
    threadId: "t-3" as ThreadId,
    title: "AKM-001 U3 · Rows",
    branch: "akm-001-1-u3-rows",
    activeAt: "2026-12-14T09:41:00.000Z",
    step: { kind: "working", plan: { step: 2, of: 4, name: "Rows" } },
  },
];

function ticket(code: string, stage: number, overrides: Partial<TicketSummary> = {}) {
  return {
    code,
    title: `${code} title`,
    stage,
    stageLabel: "Stage",
    blockedReason: null,
    project: null,
    severityLabel: "Sev 2",
    dailyStatusLabel: "Planned",
    finished: false,
    ...overrides,
  } satisfies TicketSummary;
}

const TICKETS = [
  ticket("NORD-121", 4),
  ticket("AKM-001", 6, { authorizationConfirmed: true }),
  ticket("INVOYER-021", 8, { authorizationConfirmed: true }),
  ticket("KAS-042", 13),
  ticket("BRC-2497", 12, { finished: true }),
];

function props(overrides: Partial<TodayViewProps> = {}): TodayViewProps {
  return {
    dayLabel: "Monday, December 14",
    answer: "told",
    chats: CHATS,
    steps: new Map([
      ...CHATS.map(({ chat: at, shell }) => [shell.issues![0]!.key, at] as const),
      ["AKM-001", chatStep("t-3", SESSIONS[0]!.step!)] as const,
    ]),
    sessions: SESSIONS,
    tickets: TICKETS,
    ticketsFailure: null,
    onRetryTickets: () => {},
    ...overrides,
  };
}

const state = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-harness-today-state]")?.dataset.harnessTodayState;

describe("Today", () => {
  it("switches between waiting, all clear and broke", async () => {
    await using screen = await render(<TodayView {...props()} />);
    await expect.element(page.getByText("2 chats wait on you")).toBeVisible();
    expect(state(screen.container)).toBe("waiting");
    expect(
      [...screen.container.querySelectorAll("[data-harness-ticket-step]")].map(
        (cell) => cell.textContent,
      ),
    ).toEqual([
      "You: continue the brainstorm",
      "Working · step 2 of 4",
      "No chat yet",
      "You: answer 2 questions",
    ]);
    expect(screen.container.querySelectorAll("[data-harness-waits] a")).toHaveLength(2);
    expect(
      [...screen.container.querySelectorAll<HTMLElement>("[data-harness-part]")].map(
        (group) => group.dataset.harnessPart,
      ),
    ).toEqual(["brainstorm", "coding", "testing", "blocked"]);
    expect(screen.container.textContent).not.toContain("BRC-2497");
    expect(
      [...screen.container.querySelectorAll("[data-harness-part] a")].map((row) =>
        row.getAttribute("href"),
      ),
    ).toEqual([
      "/tickets/NORD-121",
      "/tickets/AKM-001",
      "/tickets/INVOYER-021",
      "/tickets/KAS-042",
    ]);

    await screen.rerender(<TodayView {...props({ chats: [] })} />);
    await expect.element(page.getByText("Nothing waits on you")).toBeVisible();
    expect(state(screen.container)).toBe("clear");
    expect(screen.container.querySelector("[data-harness-all-clear]")).not.toBeNull();
    expect(screen.container.querySelector("[data-harness-waits]")).toBeNull();

    await screen.rerender(
      <TodayView {...props({ ticketsFailure: { unreachable: true, message: "timed out" } })} />,
    );
    await expect
      .element(page.getByRole("alert").getByText("Invoyer can't be reached"))
      .toBeVisible();
    expect(state(screen.container)).toBe("broke");
    expect(screen.container.querySelector("[data-harness-waits]")).not.toBeNull();
    expect(screen.container.querySelectorAll("[data-harness-part]")).toHaveLength(4);
  });

  it("marks only the tickets that are not on the day's plan", async () => {
    const tickets = [
      ticket("NORD-121", 4),
      ticket("INVR-595", 6, { authorizationConfirmed: true, planned: false }),
    ];
    await using screen = await render(<TodayView {...props({ tickets })} />);
    await expect.element(page.getByText("Not planned today")).toBeVisible();
    expect(
      [...screen.container.querySelectorAll("[data-harness-unplanned]")].map((mark) =>
        mark.closest("a")?.getAttribute("href"),
      ),
    ).toEqual(["/tickets/INVR-595"]);
  });

  it("routes stages 5–8 by the handoff's coding-start confirmation", async () => {
    const parts = (container: HTMLElement) =>
      Object.fromEntries(
        [...container.querySelectorAll<HTMLElement>("[data-harness-part]")].flatMap((group) =>
          [...group.querySelectorAll("a")].map((row) => [
            row.getAttribute("href"),
            group.dataset.harnessPart,
          ]),
        ),
      );
    const tickets = [ticket("A-1", 5), ticket("B-1", 8), ticket("C-1", 9)];
    await using screen = await render(<TodayView {...props({ tickets })} />);
    await expect.element(page.getByText("A-1", { exact: true })).toBeVisible();
    expect(parts(screen.container)).toEqual({
      "/tickets/A-1": "brainstorm",
      "/tickets/B-1": "brainstorm",
      "/tickets/C-1": "testing",
    });

    await screen.rerender(
      <TodayView
        {...props({
          tickets: tickets.map((t) => ({ ...t, authorizationConfirmed: t.code !== "C-1" })),
        })}
      />,
    );
    await expect.element(page.getByText("2 · Coding")).toBeVisible();
    expect(parts(screen.container)).toEqual({
      "/tickets/A-1": "coding",
      "/tickets/B-1": "testing",
      "/tickets/C-1": "testing",
    });
  });
});
