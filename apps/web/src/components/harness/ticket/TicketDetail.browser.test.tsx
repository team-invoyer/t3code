import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { stageParts } from "@t3tools/client-runtime/harness/ticket-detail";
import type { HarnessTicketUnits } from "@t3tools/contracts/harnessUnits";
import type { TicketComment, TicketDetail, TicketSummary } from "@t3tools/contracts/tickets";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { knownComputers, MAC_B } from "../../../../test/computers";
import { act, render } from "../../../../test/render";
import { clearCommentDrafts } from "./commentDrafts";
import type { PostOutcome } from "./TicketRail";
import { useTodayListStageSync } from "./TicketDetailPage";
import { TicketDetailView, type TicketDetailViewProps } from "./TicketDetailView";

const ticket = (overrides: Partial<TicketDetail> = {}): TicketDetail => ({
  code: "ABC-042",
  title: "Marketplace buyer journey",
  stage: 6,
  stageLabel: "In development",
  blockedReason: null,
  status: null,
  project: { id: 7, name: "linden" },
  parentCode: null,
  gameplan: null,
  scope: "<p>Buyers add items from several sellers.</p><ul><li>Browse</li><li>Cart</li></ul>",
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: 12,
  loggedHours: 2,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
  ...overrides,
});

const comment = (overrides: Partial<TicketComment>): TicketComment => ({
  id: 1,
  body: "<p>Pricing looks right on staging, thanks.</p>",
  authorName: "Demo Client",
  createdAt: "2026-12-01T10:00:00.000Z",
  internal: false,
  ...overrides,
});

const props = (overrides: Partial<TicketDetailViewProps> = {}): TicketDetailViewProps => ({
  asking: new Map(),
  environmentId: EnvironmentId.make("mac-a"),
  ticket: ticket(),
  comments: [],
  commentsError: null,
  onPost: () => Promise.resolve({ kind: "confirmed" }),
  units: null,
  onAnswerParked: null,
  ...overrides,
});

describe("Ticket detail", () => {
  it("posts a comment only on the Post click and shows the read-back", async () => {
    let settle: (outcome: PostOutcome) => void = () => {};
    const onPost = vi.fn(
      (_text: string) =>
        new Promise<PostOutcome>((resolve) => {
          settle = resolve;
        }),
    );
    await using screen = await render(<TicketDetailView {...props({ onPost })} />, {
      router: false,
    });
    const box = page.getByRole("textbox", { name: "Comment to the client" });
    await userEvent.type(box, "Quick question on VAT{Enter}for Latvia");
    expect(onPost).not.toHaveBeenCalled();
    await expect.element(page.getByText("Visible to client")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Post", exact: true }));
    expect(onPost).toHaveBeenCalledTimes(1);
    expect(onPost).toHaveBeenCalledWith("Quick question on VAT\nfor Latvia");
    const posting = page.getByRole("button", { name: "Posting…" });
    await expect.element(posting).toBeDisabled();
    await expect.element(box).toBeDisabled();

    settle({ kind: "confirmed" });
    await expect.element(page.getByText("Posted ✓")).toBeVisible();
    await expect.element(box).toHaveValue("");
    expect(onPost).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).not.toContain("Posting…");
  });

  it("keeps the words of a comment away once its computer was removed, and says who posts", async () => {
    const settled = Promise.withResolvers<PostOutcome>();
    const registry = knownComputers({ a: "connected", b: "connected" });
    const at = { ...props({ onPost: () => settled.promise }), environmentId: MAC_B };
    await using _screen = await render(
      <RegistryContext value={registry}>
        <TicketDetailView {...at} />
      </RegistryContext>,
      { router: false },
    );
    await expect.element(page.getByText("Visible to client, posted from Mac B")).toBeVisible();
    const box = page.getByRole("textbox", { name: "Comment to the client" });
    await userEvent.type(box, "Quick question");
    await userEvent.click(page.getByRole("button", { name: "Post", exact: true }));
    await expect.element(box).toBeDisabled();
    await act(() => clearCommentDrafts(registry, MAC_B));
    await act(() => settled.resolve({ kind: "failed", message: "It is gone." }));
    await expect.element(box).toHaveValue("");
    expect(document.body.textContent).not.toContain("It is gone.");
  });

  it("renders comment bodies as text, never as markup, and tags internal ones", async () => {
    const hostile =
      '<p>Hello &lt;script&gt;</p><img src="x" onerror="window.__ticketXss = 1"><script>window.__ticketXss = 2</script><p><b>bold</b> end</p>';
    await using screen = await render(
      <TicketDetailView
        {...props({
          comments: [
            comment({ id: 1, body: hostile }),
            comment({
              id: 2,
              authorName: "Alex",
              internal: true,
              body: "<p>VAT for sellers abroad still open.</p>",
            }),
          ],
        })}
      />,
      { router: false },
    );
    const first = screen.container.querySelector('[data-comment-id="1"]')!;
    const body = first.querySelector("[data-comment-body]")!;
    expect(body.textContent).toBe("Hello <script>\nbold end");
    expect(body.children.length).toBe(0);
    expect(screen.container.querySelector("img, script, b")).toBeNull();
    expect((window as { __ticketXss?: number }).__ticketXss).toBeUndefined();
    expect(first.textContent).not.toContain("Internal");

    const internal = screen.container.querySelector('[data-comment-id="2"]')!;
    expect(internal.textContent).toContain("Internal");
    expect(internal.className).toContain("border-warning");
  });

  it("names a comment it cannot show, and a comment without an author", async () => {
    await using screen = await render(
      <TicketDetailView
        {...props({
          comments: [
            comment({ id: 1, authorName: "" }),
            comment({ id: 2, authorName: "", body: "", createdAt: "", unreadable: true }),
          ],
        })}
      />,
      { router: false },
    );
    const row = (id: number) => screen.container.querySelector(`[data-comment-id="${id}"]`)!;
    expect(row(1).textContent).toContain("Unknown author");
    expect(row(1).textContent).toContain("Pricing looks right on staging, thanks.");
    expect(row(2).textContent).toBe("This comment can't be shown. Open it in Invoyer.");
    await expect.element(page.getByRole("heading", { name: "Comments" })).toBeVisible();
  });

  it("draws the stage bar from the stage number", async () => {
    const states = (container: HTMLElement) =>
      [...container.querySelectorAll("[data-part-state]")].map((part) =>
        part.getAttribute("data-part-state"),
      );
    await using screen = await render(<TicketDetailView {...props()} />, { router: false });
    expect(states(screen.container)).toEqual(["done", "current", "future"]);
    const segments = [...screen.container.querySelectorAll("[data-segment]")].map((segment) =>
      segment.getAttribute("data-segment"),
    );
    expect(segments.slice(0, 7)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
      "current",
      "empty",
    ]);

    await screen.rerender(<TicketDetailView {...props({ ticket: ticket({ stage: 9 }) })} />);
    await vi.waitFor(() => expect(states(screen.container)).toEqual(["done", "done", "current"]));
    await screen.rerender(<TicketDetailView {...props({ ticket: ticket({ stage: 12 }) })} />);
    await vi.waitFor(() => expect(states(screen.container)).toEqual(["done", "done", "done"]));

    expect(stageParts(13, 6).map((part) => part.state)).toEqual(["done", "blocked", "future"]);
    expect(stageParts(13, null).map((part) => part.state)).toEqual(["future", "future", "future"]);
    expect(stageParts(1, null).map((part) => part.state)).toEqual(["current", "future", "future"]);
  });

  it("carries nothing over to the next ticket: no typed answer, open description or rail tab", async () => {
    const scope = `<p>${"A long description. ".repeat(20)}</p>`;
    // Coordinators ask the same question on many tickets.
    const view = (code: string) => (
      <TicketDetailView
        {...props({
          ticket: ticket({ code, scope }),
          units: {
            ticket: code,
            coordinatorThreadId: `coordinator-${code}`,
            units: [
              {
                id: "u1",
                title: "U1",
                branch: null,
                column: "parked",
                note: "",
                parked: ["Deploy today?"],
              },
            ],
          },
          onAnswerParked: () => Promise.resolve({ ok: true }),
        })}
      />
    );
    await using screen = await render(view("ABC-1"), { router: false });
    const answer = page.getByRole("textbox", { name: "Your answer" });
    await userEvent.fill(answer, "Yes, today");
    await userEvent.click(page.getByRole("button", { name: "Show all" }));
    await expect.element(page.getByRole("button", { name: "Show less" })).toBeVisible();

    await screen.rerender(view("ABC-2"));
    await expect.element(answer).toHaveValue("");
    await expect.element(page.getByRole("button", { name: "Show all" })).toBeVisible();
    await userEvent.click(page.getByRole("tab", { name: "Status" }));
    await screen.rerender(view("ABC-3"));
    await expect
      .element(page.getByRole("tab", { name: "Ticket" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("names a unit's repository on its row, and nothing when there is none", async () => {
    const unit = { branch: "x", column: "working", note: "working", parked: [] } as const;
    const units: HarnessTicketUnits = {
      ticket: "ACME-7",
      coordinatorThreadId: "coordinator-thread",
      units: [
        { ...unit, id: "u1", title: "U1", repository: "shop-admin" },
        { ...unit, id: "u2", title: "U2", repository: null },
        { ...unit, id: "u3", title: "U3" },
      ],
    };
    await using screen = await render(<TicketDetailView {...props({ units })} />, {
      router: false,
    });
    await expect.element(page.getByText("shop-admin")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("[data-unit-column] p")];
    expect(rows.map((row) => row.textContent)).toEqual(["U1 · shop-admin", "U2", "U3"]);
  });

  it("collects each parked answer and sends them to the coordinator once, after the last", async () => {
    const units: HarnessTicketUnits = {
      ticket: "ABC-042",
      coordinatorThreadId: "coordinator-thread",
      units: [
        {
          id: "u3",
          title: "U3 Cart & checkout",
          branch: null,
          column: "parked",
          note: "Parked: VAT; shipping",
          parked: ["Show VAT at checkout?", "Ship to Latvia?"],
        },
      ],
    };
    const onAnswerParked = vi.fn(() => Promise.resolve({ ok: true as const }));
    await using screen = await render(<TicketDetailView {...props({ units, onAnswerParked })} />, {
      router: false,
    });
    await expect.element(page.getByText("1 of 2")).toBeVisible();
    await expect.element(page.getByText("Parked · 2")).toBeVisible();
    const next = page.getByRole("button", { name: "Answer · next" });
    await expect.element(next).toBeDisabled();
    await userEvent.type(page.getByRole("textbox", { name: "Your answer" }), "Per seller line");
    await userEvent.click(next);
    expect(onAnswerParked).not.toHaveBeenCalled();

    await expect.element(page.getByText("Ship to Latvia?")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Answer · send" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Skip" }));
    expect(onAnswerParked).toHaveBeenCalledTimes(1);
    expect(onAnswerParked).toHaveBeenCalledWith([
      { unit: "u3", question: "Show VAT at checkout?", answer: "Per seller line" },
      { unit: "u3", question: "Ship to Latvia?", answer: null },
    ]);
    await expect.element(page.getByText("Answers sent ✓")).toBeVisible();
    expect(screen.container.querySelector("[data-parked-question]")).toBeNull();

    // Another one was parked while the owner wrote: it is still open.
    const later = { ...units.units[0]!, id: "u4", title: "U4 Mails", parked: ["Which sender?"] };
    await screen.rerender(
      <TicketDetailView {...props({ units: { ...units, units: [later] }, onAnswerParked })} />,
    );
    await expect.element(page.getByText("Which sender?")).toBeVisible();
  });

  it("keeps handoff questions read-only while there is no coordinator", async () => {
    await using _screen = await render(
      <TicketDetailView
        {...props({
          ticket: ticket({
            handoff: { blocks: [], parked: ["CSV or XLSX?"], deviations: [], nextAction: null },
          }),
        })}
      />,
      { router: false },
    );
    await expect.element(page.getByText("CSV or XLSX?")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Skip" })).toBeDisabled();
    await expect.element(page.getByText("No chat yet. Answer there once it starts.")).toBeVisible();
  });
});

describe("Stage sync with today's list", () => {
  const listed = (stage: number): TicketSummary => ({
    code: "ABC-042",
    title: "Marketplace buyer journey",
    stage,
    stageLabel: null,
    blockedReason: null,
    project: null,
    severityLabel: null,
    dailyStatusLabel: null,
    finished: false,
  });
  function Sync(props: {
    readonly detail: TicketDetail;
    readonly list: ReadonlyArray<TicketSummary>;
    readonly refresh: () => void;
  }) {
    // A new callback each render, as a query view hands out.
    useTodayListStageSync(props.detail, props.list, () => props.refresh());
    return null;
  }

  it("refreshes a stale list once per detail fetch, never in a loop", async () => {
    const refresh = vi.fn();
    const fresh = ticket({ stage: 7 });
    await using screen = await render(<Sync detail={fresh} list={[listed(6)]} refresh={refresh} />);
    expect(refresh).toHaveBeenCalledOnce();

    // The list came back still stale; the same detail does not ask again.
    await screen.rerender(<Sync detail={fresh} list={[listed(6)]} refresh={refresh} />);
    expect(refresh).toHaveBeenCalledOnce();

    await screen.rerender(
      <Sync detail={ticket({ stage: 7 })} list={[listed(7)]} refresh={refresh} />,
    );
    expect(refresh).toHaveBeenCalledOnce();

    await screen.rerender(
      <Sync detail={ticket({ stage: 8 })} list={[listed(7)]} refresh={refresh} />,
    );
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
