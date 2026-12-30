import type { ChatAtStep } from "@t3tools/client-runtime/harness/next-steps";
import type { TodaySession } from "@t3tools/client-runtime/harness/ticket-groups";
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
  chat("t-1", "OPQ-042", { kind: "request", request: "questions", questions: 2, signoff: null }),
  chat("t-2", "WXYZ-121", { kind: "stage", stage: 4, stageLabel: null, failed: false, note: null }),
];

const SESSIONS: ReadonlyArray<TodaySession> = [
  {
    environmentId,
    threadId: "t-3" as ThreadId,
    title: "ABC-001 U3 · Rows",
    branch: "abc-001-1-u3-rows",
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
  ticket("WXYZ-121", 4),
  ticket("ABC-001", 6, { authorizationConfirmed: true }),
  ticket("INVOYER-021", 8, { authorizationConfirmed: true }),
  ticket("OPQ-042", 13),
  ticket("DEF-2497", 12, { finished: true }),
];

function props(overrides: Partial<TodayViewProps> = {}): TodayViewProps {
  return {
    dayLabel: "Monday, December 14",
    answer: "told",
    chats: CHATS,
    steps: new Map([
      ...CHATS.map(({ chat: at, shell }) => [shell.issues![0]!.key, at] as const),
      ["ABC-001", chatStep("t-3", SESSIONS[0]!.step!)] as const,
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
  it("switches between waiting, clear and broke", async () => {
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
      "",
      "You: answer 2 questions",
    ]);
    expect(screen.container.querySelectorAll("[data-harness-waits] a")).toHaveLength(2);
    expect(
      [...screen.container.querySelectorAll<HTMLElement>("[data-harness-part]")].map(
        (group) => group.dataset.harnessPart,
      ),
    ).toEqual(["brainstorm", "coding", "testing", "blocked"]);
    expect(screen.container.textContent).not.toContain("DEF-2497");
    expect(
      [...screen.container.querySelectorAll("[data-harness-part] a")].map((row) =>
        row.getAttribute("href"),
      ),
    ).toEqual([
      "/tickets/WXYZ-121",
      "/tickets/ABC-001",
      "/tickets/INVOYER-021",
      "/tickets/OPQ-042",
    ]);

    await screen.rerender(<TodayView {...props({ chats: [] })} />);
    await expect.element(page.getByText("Nothing waits on you")).toBeVisible();
    expect(state(screen.container)).toBe("clear");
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

  it("shows a project's name with some letters of it, or not at all, whatever the title leaves", async () => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await using _size = {
      [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
    };
    const project = { id: 1, name: "Abacus Shop" };
    // Stage 6 without a confirmation: "no coding start" stands between the two.
    const tickets = Array.from({ length: 60 }, (_, index) =>
      ticket(`ABC-${100 + index}`, 6, {
        title: "Smoked sausages get their own shelf ".repeat(4).slice(0, 20 + index * 2),
        authorizationConfirmed: false,
        project,
      }),
    );
    for (const width of [1440, 1100]) {
      await page.viewport(width, 900);
      await using screen = await render(<TodayView {...props({ tickets })} />);
      await expect.element(page.getByText("ABC-100", { exact: true })).toBeVisible();
      const names = [
        ...screen.container.querySelectorAll<HTMLElement>("[data-harness-ticket-project]"),
      ];
      expect(names).toHaveLength(60);
      const shown = names.filter((name) => name.offsetWidth > 0);
      expect(shown.length).toBeGreaterThan(0);
      for (const { clientWidth } of shown) expect(clientWidth).toBeGreaterThanOrEqual(40);
    }
  });

  it("marks only the tickets that are not on the day's plan", async () => {
    const tickets = [
      ticket("WXYZ-121", 4),
      ticket("JKLM-595", 6, { authorizationConfirmed: true, planned: false }),
    ];
    await using screen = await render(<TodayView {...props({ tickets })} />);
    await expect.element(page.getByText("Not planned today")).toBeVisible();
    expect(
      [...screen.container.querySelectorAll("[data-harness-unplanned]")].map((mark) =>
        mark.closest("a")?.getAttribute("href"),
      ),
    ).toEqual(["/tickets/JKLM-595"]);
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
