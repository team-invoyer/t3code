import { RegistryContext } from "@effect/atom-react";
import type { ChatSteps } from "@t3tools/client-runtime/harness/next-steps";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessNextStep,
  HarnessReadyToArchive,
  HarnessSessionAccounts,
} from "@t3tools/contracts/harnessSessions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { MAC_A, MAC_B } from "../../../../test/computers";
import { chatStep, chatStepMap } from "../../../../test/chatSteps";
import { fakeTimers, render } from "../../../../test/render";
import { type FakeTicket, ticketRegistry } from "../../../../test/ticketStatus";
import { readyToArchiveQuery, sessionAccountsQuery, SessionsPage } from "./SessionsPage";

const NOW = "2026-12-29T14:30:00.000Z";
const NONE = { kind: "none", recap: null, reportsTo: null } as const;
const working = (name: string): HarnessNextStep => ({
  kind: "working",
  plan: { step: 1, of: 4, name },
});
const ASK = { kind: "request", request: "questions", questions: 1, signoff: null } as const;

const TICKETS: ReadonlyArray<FakeTicket> = [
  {
    chat: "import",
    code: "ABC-071",
    title: "Seller import from a file",
    subs: { admin: "Admin page", reader: "Import" },
    units: [
      { title: "Database", threadId: "database", column: "merged", report: "It is in." },
      { title: "Texts", threadId: "texts", column: "merged", report: "They are in." },
    ],
  },
  {
    environmentId: MAC_B,
    chat: "delete",
    code: "ABC-075",
    title: "Warn before a seller is deleted",
    subs: { dialog: "Delete dialog" },
  },
  { chat: "alone", code: "ABC-160", title: "Buyer journey" },
  { environmentId: MAC_B, chat: "plain", title: "A question about the shop" },
  { chat: "idle", code: "ABC-161", title: "Nothing to do here" },
  // All of it is merged and its chat is at rest.
  {
    chat: "over",
    code: "ABC-162",
    title: "Long finished",
    units: [{ title: "Part", threadId: "part", column: "merged" }],
  },
];
const stepsOn = (chats: Record<string, ReadonlyArray<ReturnType<typeof chatStep>>>): ChatSteps =>
  new Map(
    Object.entries(chats).flatMap(([environmentId, steps]) => [
      ...chatStepMap(steps, environmentId),
    ]),
  );
const STEPS = stepsOn({
  [MAC_A]: [
    chatStep("import", { kind: "units", titles: ["Admin page", "Import"] }, { stage: 6 }),
    chatStep("admin", working("Reading"), {
      asksIn: "import",
      asks: { step: ASK, text: "Which of the two lists?" },
      tasks: { done: 3, of: 5 },
    }),
    chatStep("reader", working("Testing prices with a comma"), {
      asksIn: "import",
      since: "2026-12-29T14:12:00.000Z",
      tasks: { done: 4, of: 6 },
    }),
    chatStep("alone", { kind: "stage", stage: 7, stageLabel: null, failed: false, note: null }),
    chatStep("idle", NONE),
    chatStep("over", NONE, { stage: 11 }),
  ],
  [MAC_B]: [
    chatStep("delete", working("Waiting"), { stage: 6 }),
    chatStep("dialog", working("Writing the warning"), {
      asksIn: "delete",
      since: "2026-12-29T14:27:00.000Z",
    }),
    chatStep("plain", working("Reading the shop"), { since: "2026-12-29T14:20:00.000Z" }),
  ],
});

const account = (id: string, label: string) =>
  ({ id, label, reservedFor: null, fill: 0.5, status: "usable" }) as const;
const ACCOUNTS: HarnessSessionAccounts = {
  accounts: [account("main", "Main"), account("spare", "Spare")],
  placements: [{ threadId: "reader", accountId: "spare", pinned: false }],
};
const answersOf = (
  environmentId: EnvironmentId,
  accounts: HarnessSessionAccounts,
  ready: ReadonlyArray<HarnessReadyToArchive>,
) => [
  [sessionAccountsQuery({ environmentId, input: {} }), AsyncResult.success(accounts)] as const,
  [readyToArchiveQuery({ environmentId, input: {} }), AsyncResult.success(ready)] as const,
];

/** As wide as the owner's window, until the test ends. */
async function wideWindow(): Promise<AsyncDisposable> {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1440, 959);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

const pageWith = (
  tickets: ReadonlyArray<FakeTicket> = TICKETS,
  steps: ChatSteps = STEPS,
  b: "connected" | "offline" = "connected",
) => (
  <RegistryContext
    value={ticketRegistry(tickets, steps, {
      computers: { a: "connected", b },
      answers: [
        ...answersOf(MAC_A, ACCOUNTS, [
          { ticket: "ABC-071", units: ["Database", "Texts"], threadIds: ["database", "texts"] },
          { ticket: "ABC-099", units: ["Old part"], threadIds: ["old"] },
        ]),
        ...answersOf(MAC_B, { ...ACCOUNTS, accounts: ACCOUNTS.accounts.slice(0, 1) }, [
          { ticket: "ABC-075", units: ["Old dialog"], threadIds: ["old-dialog"] },
        ]),
      ],
    })}
  >
    <SessionsPage />
  </RegistryContext>
);
const ticket = (name: string) => page.getByRole("region", { name });
const rowsOf = (container: Element, code: string) =>
  [
    ...container.querySelectorAll(
      `[data-harness-status-ticket="${code}"] [data-harness-status-row]`,
    ),
  ].map((row) =>
    [...row.querySelectorAll("a > span, button")]
      .map((part) => part.textContent)
      .filter(Boolean)
      .join(" | "),
  );

describe("Sessions", () => {
  it("shows every ticket's sub-sessions over all computers, and the other chats below", async () => {
    await using _window = await wideWindow();
    using _timers = fakeTimers({ now: Date.parse(NOW) });
    await using screen = await render(pageWith());
    await expect
      .element(page.getByText("2 need you, 3 are working, 2 are merged", { exact: true }))
      .toBeVisible();

    expect(rowsOf(screen.container, "ABC-071")).toEqual([
      "Admin page | Which of the two lists? | 3 of 5 | Needs you",
      "Import | Testing prices with a comma | 4 of 6 | Working, 18 min",
    ]);
    const first = ticket("ABC-071 Seller import from a file");
    await expect.element(first.getByText("Coding", { exact: true })).toBeVisible();
    // This computer is not named, another one is.
    expect(first.element().textContent).not.toContain("Mac A");
    await expect.element(first.getByText("Main, Spare")).toBeVisible();
    expect(rowsOf(screen.container, "ABC-075")).toEqual([
      "Delete dialog | Writing the warning | Working, 3 min",
    ]);
    const second = ticket("ABC-075 Warn before a seller is deleted");
    await expect.element(second.getByText("Coding on Mac B")).toBeVisible();
    // One account is not worth a word.
    expect(second.element().textContent).not.toContain("Main");

    const others = [...screen.container.querySelectorAll("h2")].find(
      (heading) => heading.textContent === "Other chats",
    )!.parentElement!;
    expect(
      [...others.querySelectorAll("a")].map((link) => link.getAttribute("aria-label")),
    ).toEqual([
      "ABC-160 Buyer journey · Mac A, Start the test, Needs you",
      "A question about the shop · Mac B, Reading the shop, Working, 10 min",
    ]);
    for (const text of ["Nothing to do here", "Long finished"]) {
      expect(screen.container.textContent).not.toContain(text);
    }
  });

  it("shows a long title while there is room, and the computer's name in any case", async () => {
    await using _window = await wideWindow();
    const title = "Hide the sold-out badge on the page of a product with two languages";
    const chats: ReadonlyArray<FakeTicket> = [{ environmentId: MAC_B, chat: "long", title }];
    const steps = stepsOn({ [MAC_B]: [chatStep("long", working("Reading"))] });
    await using _screen = await render(pageWith(chats, steps));
    const link = page.getByRole("link", { name: / · Mac B, Reading, Working/u });
    await expect.element(link).toBeVisible();
    const isWhole = (text: string) => {
      const box = link.getByText(text, { exact: true }).element();
      return box.scrollWidth <= box.clientWidth;
    };
    expect([isWhole(title), isWhole("· Mac B")]).toEqual([true, true]);
    await page.viewport(900, 800);
    expect([isWhole(title), isWhole("· Mac B")]).toEqual([false, true]);
  });

  it("leads to the ticket's chat from what needs the owner, else to the sub-session", async () => {
    await using _window = await wideWindow();
    await using screen = await render(pageWith(), { router: "/sessions" });
    const first = ticket("ABC-071 Seller import from a file");
    await expect
      .element(first.getByRole("link", { name: "Open chat" }))
      .toHaveAttribute("href", `/${MAC_A}/import`);
    await expect
      .element(first.getByRole("link", { name: /^Import/ }))
      .toHaveAttribute("href", `/${MAC_A}/reader`);
    await userEvent.click(first.getByRole("button", { name: "Needs you: Admin page" }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe(`/${MAC_A}/import`));
  });

  it("keeps the tickets of a lost computer, without a word that they work", async () => {
    await using _window = await wideWindow();
    await using screen = await render(pageWith(TICKETS, STEPS, "offline"));
    const lost = ticket("ABC-075 Warn before a seller is deleted");
    await expect.element(lost.getByText(/^Coding on Mac B, last seen /)).toBeVisible();
    expect(rowsOf(screen.container, "ABC-075")).toEqual([
      "Delete dialog | Writing the warning | Was working",
    ]);
    await expect.element(lost.getByRole("button", { name: /^Archive/ })).not.toBeInTheDocument();
    await expect
      .element(page.getByText("2 need you, 1 is working, 2 are not connected, 2 are merged"))
      .toBeVisible();
  });

  it("names a computer that is off, whose chats may be missing here", async () => {
    await using _window = await wideWindow();
    const onA = TICKETS.filter(({ environmentId }) => environmentId === undefined);
    await using screen = await render(pageWith(onA, STEPS, "offline"));
    const note = page.getByText("Mac B is not connected, so more may wait there.");
    await expect.element(note).toBeVisible();
    await screen.rerender(pageWith(onA, STEPS));
    await expect.element(page.getByText(/^2 need you/)).toBeVisible();
    await expect.element(note).not.toBeInTheDocument();
  });

  it("archives a ticket's merged ones in its line, also those of a chat that is gone", async () => {
    await using _window = await wideWindow();
    await using _screen = await render(pageWith());
    const first = ticket("ABC-071 Seller import from a file");
    await expect.element(first.getByRole("button", { name: "Archive 2 merged" })).toBeVisible();
    await userEvent.click(first.getByRole("button", { name: "2 merged", exact: true }));
    await expect.element(first.getByText("They are in")).toBeVisible();
    await expect
      .element(ticket("ABC-099").getByRole("button", { name: "Archive 1 merged" }))
      .toBeVisible();
  });

  it("says what the ticket's own chat asks beside its sub-sessions", async () => {
    await using _window = await wideWindow();
    const steps = new Map(STEPS);
    for (const [key, step] of steps) {
      if (step.threadId === "import") steps.set(key, { ...step, step: ASK });
    }
    await using _screen = await render(pageWith(TICKETS, steps));
    const first = ticket("ABC-071 Seller import from a file");
    await expect.element(first.getByText("Needs you: Answer 1 question ·")).toBeVisible();
    await expect.element(page.getByText(/^3 need you/)).toBeVisible();
  });

  it("says in red that a ticket's live version is broken", async () => {
    await using _window = await wideWindow();
    const steps = new Map(STEPS);
    for (const [key, step] of steps) {
      if (step.threadId !== "import") continue;
      steps.set(key, { ...step, step: { ...ASK, liveBroken: { why: "No price." } } });
    }
    await using _screen = await render(pageWith(TICKETS, steps));
    const first = ticket("ABC-071 Seller import from a file");
    await expect
      .element(first.getByText("Needs you: The live check failed ·"))
      .toHaveClass("text-destructive");
  });

  it("does not call it nothing before the computers have told", async () => {
    await using _window = await wideWindow();
    await using _screen = await render(pageWith([], new Map()));
    await expect.element(page.getByText("Reading the chats…")).toBeVisible();
    await expect.element(page.getByText(/^0 /)).not.toBeInTheDocument();
  });
});
