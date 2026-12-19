import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { HarnessOwnerCard, HarnessSettingsCard } from "@t3tools/contracts/harnessWaiting";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import type { WaitingItem } from "./waitingModel";
import { WaitingView } from "./WaitingView";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const DRAFT_TEXT = "Hi Loreta,\n<b>bold</b> <img src=x onerror=alert(1)> stays text.";

const timeCard: HarnessOwnerCard = {
  id: "card-time",
  threadId: "thread-brc",
  ticketCode: "BRC-2497",
  createdAt: "2026-12-19T10:00:00.000Z",
  proposal: {
    kind: "timeEntry",
    hours: 1.5,
    description: "Checked the widget.",
    chain: null,
    runningTotal: null,
  },
};
const draftCard: HarnessOwnerCard = {
  id: "card-draft",
  threadId: "thread-brc",
  ticketCode: "BRC-2497",
  createdAt: "2026-12-19T11:00:00.000Z",
  proposal: { kind: "clientDraft", label: "Reply on the widget", text: DRAFT_TEXT },
};
const settingsCard: HarnessSettingsCard = {
  folder: "~/Code/akm",
  sources: [{ path: "~/Code/akm/.claude/settings.json", text: '{"hooks":{}}' }],
  seen: "seen-1",
  threadIds: [],
};

const item = (overrides: Partial<WaitingItem> & Pick<WaitingItem, "id" | "action">) =>
  ({
    group: "coding",
    filter: null,
    icon: "question",
    ticket: "KAS-042",
    title: "Title",
    detail: null,
    since: "2026-12-19T11:18:00.000Z",
    urgent: false,
    ...overrides,
  }) satisfies WaitingItem;

const ITEMS: ReadonlyArray<WaitingItem> = [
  item({
    id: "thread",
    filter: "questions",
    title: "Answer a question",
    action: {
      type: "thread",
      label: "Open in chat",
      thread: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("thread-1") },
    },
  }),
  item({
    id: "book",
    group: "bookkeeping",
    filter: "hours",
    icon: "clock",
    title: "Time entry proposed",
    action: { type: "book", label: "Book 1.5h", card: timeCard },
  }),
  item({
    id: "draft",
    group: "bookkeeping",
    icon: "draft",
    title: "Client reply drafted",
    action: { type: "card", label: "Review draft", card: draftCard },
  }),
  item({
    id: "settings",
    group: "setup",
    filter: "setup",
    icon: "folder",
    ticket: null,
    title: "Approve the folder's hooks and permissions",
    since: null,
    action: { type: "settings", label: "Review settings", card: settingsCard },
  }),
  item({
    id: "packet",
    group: "shipping",
    filter: "gates",
    icon: "shield",
    title: "Smoke passed",
    action: { type: "route", label: "Open packet", to: "/smoke-runs" },
  }),
];

function setup() {
  const onCardAction = vi.fn(async () => {});
  const onApproveSettings = vi.fn(async () => {});
  const ui = (
    <WaitingView
      items={ITEMS}
      now={NOW}
      onCardAction={onCardAction}
      onApproveSettings={onApproveSettings}
    />
  );
  return { ui, onCardAction, onApproveSettings };
}

describe("Waiting on you", () => {
  it("lists items by what they hold up and filters them", async () => {
    const { ui } = setup();
    await using screen = await render(ui, { router: "/waiting" });
    await expect.element(screen.getByText("5 waiting")).toBeVisible();
    const order = () =>
      [...screen.container.querySelectorAll("[data-harness-waiting-item]")].map((row) =>
        row.getAttribute("data-harness-waiting-item"),
      );
    expect(order()).toEqual(["thread", "packet", "book", "draft", "settings"]);
    await userEvent.click(screen.getByRole("button", { name: "Hours 1" }));
    await vi.waitFor(() => expect(order()).toEqual(["book"]));
  });

  it("acts only on the owner's click, and each action opens the right thing", async () => {
    const { ui, onCardAction, onApproveSettings } = setup();
    await using screen = await render(ui, { router: "/waiting" });
    await expect.element(screen.getByText("5 waiting")).toBeVisible();
    expect(onCardAction).not.toHaveBeenCalled();
    expect(onApproveSettings).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Book 1.5h" }));
    await vi.waitFor(() => expect(onCardAction).toHaveBeenCalledTimes(1));
    expect(onCardAction).toHaveBeenCalledWith("card-time", "accept");

    await userEvent.click(screen.getByRole("button", { name: "Review draft" }));
    const draftDialog = page.getByRole("dialog");
    await expect.element(draftDialog.getByText("Reply to the client on BRC-2497")).toBeVisible();
    expect(onCardAction).toHaveBeenCalledTimes(1);
    await userEvent.click(draftDialog.getByRole("button", { name: "Approve and post" }));
    await vi.waitFor(() => expect(onCardAction).toHaveBeenLastCalledWith("card-draft", "accept"));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Review settings" }));
    const settingsDialog = page.getByRole("dialog");
    await expect.element(settingsDialog.getByText('{"hooks":{}}')).toBeVisible();
    expect(onApproveSettings).not.toHaveBeenCalled();
    await userEvent.click(settingsDialog.getByRole("button", { name: "Approve settings" }));
    await vi.waitFor(() => expect(onApproveSettings).toHaveBeenCalledWith(settingsCard));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Open packet" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/smoke-runs"));

    await userEvent.click(screen.getByRole("button", { name: "Open in chat" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/env-1/thread-1"));
  });

  it("renders card text as plain text", async () => {
    const { ui } = setup();
    await using screen = await render(ui, { router: "/waiting" });
    await userEvent.click(screen.getByRole("button", { name: "Review draft" }));
    const body = page.getByRole("dialog").element().querySelector("[data-harness-card-text]");
    await vi.waitFor(() => expect(body?.textContent).toBe(DRAFT_TEXT));
    expect(body?.querySelector("b, img")).toBeNull();
  });
});
