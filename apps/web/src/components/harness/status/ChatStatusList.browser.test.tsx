import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { MAC_A } from "../../../../test/computers";
import { chatStep, chatStepMap } from "../../../../test/chatSteps";
import { fakeTimers, render } from "../../../../test/render";
import { type FakeTicket, ticketRegistry } from "../../../../test/ticketStatus";
import { ChatStatusList, FOLDED_KEY } from "./ChatStatusList";

const NOW = "2026-12-29T09:30:00.000Z";
const STAGE = { kind: "stage", stage: 6, stageLabel: null, failed: false, note: null } as const;
const NONE = { kind: "none", recap: null, reportsTo: "ABC-071" } as const;
const REQUEST = { kind: "request", request: "command", questions: 1, signoff: null } as const;
const working = (name: string): HarnessNextStep => ({
  kind: "working",
  plan: { step: 1, of: 6, name },
});
const sub = (id: string, step: HarnessNextStep, rest: Partial<HarnessChatStep> = {}) =>
  chatStep(id, step, { asksIn: "coord", ...rest });

/** The drawing's ticket. */
const TICKET: FakeTicket = {
  chat: "coord",
  code: "ABC-071",
  title: "Seller import from a file",
  subs: {
    database: "ABC-071 Database",
    import: "ABC-071 Import",
    admin: "ABC-071 Admin page",
    phone: "ABC-071 Phone layout",
  },
  units: [
    {
      title: "ABC-071 Database",
      threadId: "database",
      report: "New table for the import, tests pass. More below.",
    },
  ],
};
const STEPS = [
  chatStep("coord", STAGE, {
    stage: 6,
    approvals: [
      {
        threadId: "admin-helper",
        requestId: "ask",
        session: { threadId: "admin", title: "Admin page" },
        since: NOW,
      },
    ],
  }),
  sub("database", NONE, { tasks: { done: 4, of: 4 } }),
  sub("import", working("Testing prices with a comma"), {
    since: "2026-12-29T09:12:00.000Z",
    tasks: { done: 4, of: 6 },
  }),
  sub("admin", working("Reading the files"), {
    asks: { step: REQUEST, text: "Asks for a package that reads Excel files" },
    tasks: { done: 3, of: 5 },
  }),
  sub("phone", working("Looking at the table on a small screen"), {
    since: "2026-12-29T09:23:00.000Z",
    tasks: { done: 2, of: 3 },
  }),
];

const listOf = (
  ticket: FakeTicket = TICKET,
  steps: ReadonlyArray<HarnessChatStep> = STEPS,
  width = 1180,
) => (
  <RegistryContext value={ticketRegistry([ticket], chatStepMap(steps, MAC_A))}>
    <div data-chat-column="" className="flex h-160 flex-col bg-card" style={{ width }}>
      <ChatStatusList threadRef={scopeThreadRef(MAC_A, ThreadId.make(ticket.chat))} />
      <div className="grow">The conversation</div>
      <section data-child-approval="other">
        <button type="button">Allow the other one</button>
      </section>
      <section data-child-approval="admin-helper">
        <button type="button">Admin page</button>
        <button type="button" disabled>
          Decline
        </button>
        <button type="button">Allow</button>
      </section>
      <section data-harness-next-step="request">
        <button type="button">Open the sub-session</button>
      </section>
    </div>
  </RegistryContext>
);
const rowTexts = (container: Element) =>
  [...container.querySelectorAll("[data-harness-status-row]")].map((row) =>
    [...row.querySelectorAll("a > span, button")]
      .map((part) => part.textContent)
      .filter(Boolean)
      .join(" | "),
  );
const toggle = () => page.getByRole("button", { name: /^\d+ sub-sessions/ });

describe("the status list above a chat", () => {
  it("says what every sub-session does, and how far it is", async () => {
    using _timers = fakeTimers({ now: Date.parse(NOW) });
    await using screen = await render(listOf());
    expect(rowTexts(screen.container)).toEqual([
      "Admin page | Asks for a package that reads Excel files | 3 of 5 | Needs you",
      "Import | Testing prices with a comma | 4 of 6 | Working, 18 min",
      "Phone layout | Looking at the table on a small screen | 2 of 3 | Working, 7 min",
      "Database | New table for the import, tests pass | 4 of 4 | Done",
    ]);
    await expect.element(toggle()).toHaveTextContent("4 sub-sessions1 needs you2 working · 1 done");
    // A row opens its sub-session, and a screen reader hears it as one.
    const row = page.getByRole("link", {
      name: "Import, Testing prices with a comma, 4 of 6, Working, 18 min",
    });
    await expect.element(row).toHaveAttribute("href", `/${MAC_A}/import`);
  });

  it("folds to its first line, and each ticket stays as the owner left it", async () => {
    using _storage = { [Symbol.dispose]: () => localStorage.removeItem(FOLDED_KEY) };
    const other: FakeTicket = { ...TICKET, chat: "coord", code: "ABC-072" };
    {
      await using screen = await render(listOf());
      await userEvent.click(toggle());
      await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
      expect(rowTexts(screen.container)).toEqual([]);
      await expect.element(page.getByText("1 needs you")).toBeVisible();
    }
    {
      await using screen = await render(listOf(other));
      expect(rowTexts(screen.container)).toHaveLength(4);
    }
    await using screen = await render(listOf());
    expect(rowTexts(screen.container)).toEqual([]);
    await userEvent.click(toggle());
    expect(rowTexts(screen.container)).toHaveLength(4);
  });

  it("shows six rows, the others and the merged ones on a click", async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `s${index}`);
    const ticket: FakeTicket = {
      ...TICKET,
      subs: Object.fromEntries(ids.map((id) => [id, `Part ${id}`])),
      units: ["s0", "s1"].map((id) => ({
        title: `Part ${id}`,
        threadId: id,
        column: "merged",
        report: "It is in.",
      })),
    };
    const steps = [
      chatStep("coord", STAGE, { stage: 6 }),
      ...ids.map((id) => sub(id, ["s0", "s1"].includes(id) ? NONE : working("Reading"))),
    ];
    await using screen = await render(listOf(ticket, steps));
    await expect.element(toggle()).toHaveTextContent("11 sub-sessions9 working · 2 merged");
    const names = () => rowTexts(screen.container).map((text) => text.split(" | ")[0]);
    expect(names()).toEqual(["s2", "s3", "s4", "s5", "s6", "s7"].map((id) => `Part ${id}`));
    await userEvent.click(page.getByRole("button", { name: "Show 3 more" }));
    expect(names()).toHaveLength(9);
    await userEvent.click(page.getByRole("button", { name: "2 merged" }));
    expect(names().slice(-2)).toEqual(["Part s0", "Part s1"]);
    await userEvent.click(page.getByRole("button", { name: "2 merged" }));
    await userEvent.click(page.getByRole("button", { name: "Show fewer" }));
    expect(names()).toHaveLength(6);
  });

  it("Needs you leads to the card, and to the bar where there is none", async () => {
    const place = (screen: { readonly container: Element }, selector: string) =>
      screen.container.querySelector<HTMLElement>(selector);
    {
      await using screen = await render(listOf());
      const allowed = vi.fn();
      const card = place(screen, '[data-child-approval="admin-helper"]')!;
      card.addEventListener("click", allowed);
      const needsYou = page.getByRole("button", { name: "Needs you: Admin page" });
      (needsYou.element() as HTMLElement).focus();
      // Held down, the key goes on where the focus is then: it must not answer by itself.
      await userEvent.keyboard("{Enter>3/}");
      await expect.element(card).toHaveFocus();
      expect(allowed).not.toHaveBeenCalled();
      await userEvent.keyboard("{Tab}");
      expect(card.contains(document.activeElement)).toBe(true);
    }
    const [coord, ...rest] = STEPS;
    const { approvals: _, ...withoutCard } = coord!;
    await using screen = await render(listOf(TICKET, [withoutCard, ...rest]));
    await userEvent.click(page.getByRole("button", { name: "Needs you: Admin page" }));
    await expect.element(place(screen, "[data-harness-next-step]")).toHaveFocus();
  });

  it("makes room for the question on the Interview tab", async () => {
    await using screen = await render(<div data-harness-session-tab="interview">{listOf()}</div>);
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-harness-status-list]"))
      .not.toBeVisible();
  });

  it("is not there for a chat without sub-sessions", async () => {
    await using screen = await render(
      listOf({ chat: "coord", code: "ABC-071", title: "Seller import" }, [
        chatStep("coord", STAGE, { stage: 6 }),
      ]),
    );
    expect(screen.container.querySelector<HTMLElement>("[data-harness-status-list]")).toBeNull();
  });

  it("agents' words stay text, on one line that fits", async () => {
    const steps = STEPS.map((step) =>
      step.threadId === "import"
        ? {
            ...step,
            step: working("<img src=x onerror=alert(1)> [a](https://x.example) ".repeat(9)),
          }
        : step,
    );
    const ticket = {
      ...TICKET,
      subs: { ...TICKET.subs, phone: "A sub-session with a name of over forty letters" },
    };
    await using screen = await render(listOf(ticket, steps, 700));
    const list = screen.container.querySelector("[data-harness-status-list]")!;
    expect(list.querySelector("img")).toBeNull();
    expect(list.textContent).toContain("<img src=x onerror=alert(1)> a");
    expect(list.scrollWidth).toBe(list.clientWidth);
    for (const row of list.querySelectorAll("[data-harness-status-row]")) {
      expect(row.getBoundingClientRect().height).toBe(30);
    }
  });
});
