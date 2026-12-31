import { RegistryContext } from "@effect/atom-react";
import type { ChatAtStep } from "@t3tools/client-runtime/harness/next-steps";
import {
  cardWaitingItems,
  parkedNotes,
  serverWaitingItems,
  type WaitingEntry as WaitingItem,
} from "@t3tools/client-runtime/harness/waiting-items";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type {
  HarnessOwnerCard,
  HarnessSettingsCard,
  HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useMessages as useGT } from "gt-react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture } from "~/test-fixtures";

import { chatStep } from "../../../../test/chatSteps";
import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { useWaitingItems } from "./waitingSources";
import { WaitingView } from "./WaitingView";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const DRAFT_TEXT = "Hi Ann,\n<b>bold</b> <img src=x onerror=alert(1)> stays text.";

const timeCard: HarnessOwnerCard = {
  id: "card-time",
  threadId: "thread-def",
  ticketCode: "DEF-2497",
  createdAt: "2026-12-19T10:00:00.000Z",
  unconfirmedAt: null,
  proposal: {
    kind: "timeEntry",
    hours: 1.5,
    description: "Checked the widget.",
    chain: null,
    runningTotal: null,
  },
  seen: "seen-time",
};
const draftCard: HarnessOwnerCard = {
  id: "card-draft",
  threadId: "thread-def",
  ticketCode: "DEF-2497",
  createdAt: "2026-12-19T11:00:00.000Z",
  unconfirmedAt: null,
  proposal: { kind: "clientDraft", label: "Reply on the widget", text: DRAFT_TEXT },
  seen: "seen-draft",
};
const settingsCard: HarnessSettingsCard = {
  folder: "~/Code/abc",
  sources: [{ path: "~/Code/abc/.claude/settings.json", text: '{"hooks":{}}' }],
  seen: "seen-1",
  threadIds: [],
};

const item = (overrides: Partial<WaitingItem> & Pick<WaitingItem, "id" | "action">) =>
  ({
    group: "bookkeeping",
    icon: "question",
    ticket: "ABC-042",
    title: "Title",
    detail: null,
    since: "2026-12-19T11:18:00.000Z",
    ...overrides,
  }) satisfies WaitingItem;

const waiting = (id: string, ticket: string): ChatAtStep => ({
  shell: {
    ...makeThreadFixture({
      id: ThreadId.make(id),
      environmentId: EnvironmentId.make("env-1"),
      title: id,
    }),
    issues: [
      {
        tracker: "invoyer",
        key: ticket,
        displayKey: ticket,
        title: "Filter by colour",
      } as ThreadIssueLink,
    ],
  },
  chat: chatStep(id, {
    kind: "stage",
    stage: 8,
    stageLabel: "In testing",
    failed: false,
    note: null,
  }),
});

const ITEMS: ReadonlyArray<WaitingItem> = [
  item({
    id: "thread",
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
    icon: "clock",
    title: "Time entry proposed",
    action: { type: "card", label: "Review entry", card: timeCard },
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
    icon: "folder",
    ticket: null,
    title: "Approve the folder's hooks and permissions",
    since: null,
    action: { type: "settings", label: "Review settings", card: settingsCard },
  }),
  item({
    id: "packet",
    icon: "shield",
    title: "Smoke passed",
    action: { type: "route", label: "Open packet", to: "/testing-runs" },
  }),
];

function setup(items = ITEMS) {
  const onCardAction = vi.fn(async () => {});
  const onApproveSettings = vi.fn(async () => {});
  const onDismissNotice = vi.fn(async () => {});
  const ui = (
    <WaitingView
      answer="told"
      chats={[waiting("coord", "ABC-042")]}
      aside={[]}
      settings={[]}
      items={items}
      now={NOW}
      onCardAction={onCardAction}
      onApproveSettings={onApproveSettings}
      onDismissNotice={onDismissNotice}
    />
  );
  return { ui, onCardAction, onApproveSettings };
}

describe("Waiting on you", () => {
  it("lists the chats first and filters by what waits", async () => {
    const { ui } = setup();
    await using screen = await render(ui, { router: "/waiting" });
    await expect.element(screen.getByText("1 chat waits on you")).toBeVisible();
    const order = () =>
      [
        ...screen.container.querySelectorAll<HTMLElement>(
          "[data-harness-chat-step], [data-harness-waiting-item]",
        ),
      ].map((row) => row.dataset.harnessChatStep ?? row.dataset.harnessWaitingItem);
    expect(order()).toEqual(["coord", "thread", "book", "draft", "packet", "settings"]);
    await userEvent.click(screen.getByRole("button", { name: "Chats" }));
    await vi.waitFor(() => expect(order()).toEqual(["coord"]));
    await userEvent.click(screen.getByRole("button", { name: "Setup 1" }));
    await vi.waitFor(() => expect(order()).toEqual(["settings"]));
  });

  it("acts only on the owner's click, and each action opens the right thing", async () => {
    const { ui, onCardAction, onApproveSettings } = setup();
    await using screen = await render(ui, { router: "/waiting" });
    await expect.element(screen.getByText("1 chat waits on you")).toBeVisible();
    expect(onCardAction).not.toHaveBeenCalled();
    expect(onApproveSettings).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Review entry" }));
    const entryDialog = page.getByRole("dialog");
    await expect.element(entryDialog.getByText("Checked the widget.")).toBeVisible();
    expect(onCardAction).not.toHaveBeenCalled();
    await userEvent.click(entryDialog.getByRole("button", { name: "Book 1.5h" }));
    await vi.waitFor(() => expect(onCardAction).toHaveBeenCalledTimes(1));
    expect(onCardAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: "card-time", seen: "seen-time" }),
      "accept",
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Review draft" }));
    const draftDialog = page.getByRole("dialog");
    await expect.element(draftDialog.getByText("DEF-2497")).toBeVisible();
    expect(onCardAction).toHaveBeenCalledTimes(1);
    await userEvent.click(draftDialog.getByRole("button", { name: "Approve and post" }));
    await vi.waitFor(() =>
      expect(onCardAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "card-draft", seen: "seen-draft" }),
        "accept",
      ),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Review settings" }));
    const settingsDialog = page.getByRole("dialog");
    await expect.element(settingsDialog.getByText('{"hooks":{}}')).toBeVisible();
    expect(onApproveSettings).not.toHaveBeenCalled();
    await userEvent.click(settingsDialog.getByRole("button", { name: "Approve settings" }));
    await vi.waitFor(() => expect(onApproveSettings).toHaveBeenCalledWith(settingsCard));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Open packet" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/testing-runs"));

    await userEvent.click(screen.getByRole("button", { name: "Open in chat" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/env-1/thread-1"));
  });

  it("names what a screen would not draw wherever the owner lets a text out", async () => {
    const odd = "Ask\u202Eann";
    const proposal = {
      kind: "task",
      project: { id: 1, name: "Shop" },
      parentCode: null,
      title: odd,
      description: odd,
    };
    const cards = [
      { ...draftCard, proposal: { kind: "clientDraft", label: odd, text: odd } },
      { ...draftCard, id: "card-task", proposal },
    ] as ReadonlyArray<HarnessOwnerCard>;
    const items = cards.map((card) =>
      item({
        id: card.id,
        title: card.id,
        action: { type: "card", label: `Open ${card.id}`, card },
      }),
    );
    await using screen = await render(setup(items).ui);
    for (const { id } of cards) {
      await userEvent.click(screen.getByRole("button", { name: `Open ${id}` }));
      const dialog = page.getByRole("dialog");
      await expect.element(dialog.getByText("U+202E").first()).toBeVisible();
      expect(dialog.getByText("U+202E").elements()).toHaveLength(2);
      expect(dialog.element().textContent).not.toContain("\u202E");
      await userEvent.click(dialog.getByRole("button", { name: "Dismiss" }));
      await expect.element(dialog).not.toBeInTheDocument();
    }
  });

  it("opens the folder of the sub-session that a ticket's chat asks for", async () => {
    const chat = waiting("coord", "ABC-042");
    const from = { threadId: "unit", title: "Shelves unit" };
    const onApproveSettings = vi.fn(async () => {});
    const environmentId = MAC_A;
    const own = { ...settingsCard, environmentId, threadIds: ["coord"], seen: "seen-own" };
    const unit = { ...settingsCard, environmentId, threadIds: ["unit"], seen: "seen-unit" };
    // Another computer names the ids of its chats itself.
    const other = { ...unit, environmentId: MAC_B, seen: "seen-other" };
    const registry = knownComputers({ a: "connected", b: "connected" });
    await using screen = await render(
      <RegistryContext value={registry}>
        <WaitingView
          answer="told"
          chats={[
            {
              shell: { ...chat.shell, environmentId },
              chat: {
                ...chat.chat,
                step: { kind: "request", request: "settings", questions: 0, signoff: null, from },
              },
            },
          ]}
          aside={[]}
          settings={[other, own, unit]}
          items={[]}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={onApproveSettings}
          onDismissNotice={async () => {}}
        />
      </RegistryContext>,
      { router: "/waiting" },
    );
    await expect.element(screen.getByText(/Asked by Shelves unit/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Review settings" }));
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Approve settings" }),
    );
    await vi.waitFor(() => expect(onApproveSettings).toHaveBeenCalledWith(unit, environmentId));
  });

  it("renders card text as plain text", async () => {
    const { ui } = setup();
    await using screen = await render(ui, { router: "/waiting" });
    await userEvent.click(screen.getByRole("button", { name: "Review draft" }));
    const body = page.getByRole("dialog").element().querySelector("[data-harness-card-text]");
    await vi.waitFor(() => expect(body?.textContent).toBe(DRAFT_TEXT));
    expect(body?.querySelector("b, img")).toBeNull();
  });

  it("lists a chat once: what its own step covers is left out", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const notice = (id: string, threadId: string | null = null): HarnessWaitingServerItem => ({
      kind: "notice",
      id,
      title: id,
      body: "Its own words.",
      threadId,
      since: "2026-12-19T11:00:00.000Z",
    });
    const merged = (branch: string): HarnessWaitingServerItem => ({
      kind: "mergedBranch",
      ticket: "ABC-042",
      branch,
      threadId: "coord",
    });
    const server: ReadonlyArray<HarnessWaitingServerItem> = [
      { kind: "parked", ticket: "ABC-042", questions: 2, units: ["U3"], threadId: "old-coord" },
      { kind: "parked", ticket: "ABC-043", questions: 1, units: ["U1"], threadId: "gone" },
      notice("push:coord", "coord"),
      notice("push:busy", "busy"),
      // These go on by themselves.
      notice("claude_unreachable"),
      notice("accounts_dry:busy", "busy"),
      { kind: "invoyerDisconnected" },
      merged("unit/u3"),
      merged("unit/u5"),
    ];
    let items: ReadonlyArray<WaitingItem> = [];
    function Probe() {
      const chat = waiting("coord", "ABC-042");
      items = serverWaitingItems(server, [chat], [chat.shell], environmentId, useGT());
      return null;
    }
    await using _screen = await render(<Probe />);
    expect(items.map((entry) => [entry.id, entry.group])).toEqual([
      ["parked:ABC-043", "bookkeeping"],
      ["notice:push:busy", "bookkeeping"],
      ["notice:claude_unreachable", "setup"],
      ["notice:accounts_dry:busy", "setup"],
      ["setup:invoyer", "setup"],
      ["branches:ABC-042", "setup"],
    ]);
    expect(items.at(-1)).toMatchObject({
      title: "2 merged branches can be deleted",
      detail: "unit/u3, unit/u5",
    });
    // Each notice leaves on the owner's click.
    expect(
      items.flatMap((entry) =>
        entry.action.type === "notice" ? entry.action.id : (entry.dismissNotice ?? []),
      ),
    ).toEqual(["push:busy", "claude_unreachable", "accounts_dry:busy"]);
  });

  it("a listed chat's row says that questions are parked there too, once", async () => {
    const parked = (ticket: string, questions: number, threadId: string) =>
      ({ kind: "parked", ticket, questions, units: ["U3"], threadId }) as const;
    const blocked: ChatAtStep = {
      ...waiting("blocked", "ABC-044"),
      chat: chatStep("blocked", { kind: "unblock", reason: "2 parked questions" }),
    };
    const chats = [
      // Two chats on one ticket: the batch belongs to the one its sub-sessions report to.
      waiting("side", "ABC-042"),
      waiting("coord", "ABC-042"),
      waiting("moved", "ABC-043"),
      blocked,
    ];
    const server: ReadonlyArray<HarnessWaitingServerItem> = [
      parked("ABC-042", 3, "coord"),
      parked("ABC-043", 1, "gone"),
      parked("ABC-044", 2, "blocked"),
    ];
    function Probe() {
      const gt = useGT();
      const environmentId = EnvironmentId.make("env-1");
      const shells = chats.map(({ shell }) => shell);
      return (
        <WaitingView
          answer="told"
          chats={chats}
          notes={parkedNotes(server, chats, environmentId, gt)}
          aside={[]}
          settings={[]}
          items={serverWaitingItems(server, chats, shells, environmentId, gt)}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={async () => {}}
        />
      );
    }
    await using screen = await render(<Probe />);
    const rows = [...screen.container.querySelectorAll("[data-harness-chat-step]")].map(
      (row) => row.textContent?.match(/\d+ parked questions?/gu) ?? [],
    );
    expect(rows).toEqual([
      [],
      ["3 parked questions"],
      ["1 parked question"],
      ["2 parked questions"],
    ]);
    expect(screen.container.querySelector("[data-harness-waiting-item]")).toBeNull();
  });

  it("lists a folder's settings only when no open chat waits for them", async () => {
    const environmentId = EnvironmentId.make("env-a");
    const shell = (id: string, archivedAt: string | null = null) => ({
      ...makeThreadFixture({ id: ThreadId.make(id), environmentId, title: id }),
      archivedAt,
    });
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, [
          shell("held"),
          shell("closed", "2026-12-19T11:00:00.000Z"),
        ]),
      ],
    });
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    const card = (folder: string, threadIds: ReadonlyArray<string>) => ({
      ...settingsCard,
      folder,
      threadIds,
    });
    let items: ReadonlyArray<WaitingItem> = [];
    function Probe() {
      items = useWaitingItems(
        {
          cards: [timeCard],
          settings: [card("~/Code/opq", ["closed", "held"]), card("~/Code/old", ["closed"])],
          items: [{ kind: "chromeDisconnected" }],
        } as never,
        [],
        environmentId,
      );
      return null;
    }
    await using _screen = await render(
      <RegistryContext value={registry}>
        <Probe />
      </RegistryContext>,
    );
    expect(items.map((entry) => [entry.id, entry.group, entry.detail])).toEqual([
      ["card:card-time", "bookkeeping", "1.5h"],
      ["setup:chrome", "setup", null],
      ["settings:~/Code/old", "setup", "~/Code/old"],
    ]);
  });

  it("a time entry is booked or dismissed only in its opened card", async () => {
    const onCardAction = vi.fn(async (_card: HarnessOwnerCard, _action: string) => {});
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          answer="told"
          chats={[]}
          aside={[]}
          settings={[]}
          items={cardWaitingItems([timeCard], gt)}
          now={NOW}
          onCardAction={onCardAction}
          onApproveSettings={async () => {}}
          onDismissNotice={async () => {}}
        />
      );
    }
    await using screen = await render(<Probe />);
    const dialog = page.getByRole("dialog");
    for (const [button, action] of [
      ["Dismiss", "dismiss"],
      ["Book 1.5h", "accept"],
    ] as const) {
      onCardAction.mockClear();
      await userEvent.click(screen.getByRole("button", { name: "Review entry" }));
      await expect.element(dialog.getByText("Checked the widget.")).toBeVisible();
      expect(onCardAction).not.toHaveBeenCalled();
      await userEvent.click(dialog.getByRole("button", { name: button }));
      await expect.element(dialog).not.toBeInTheDocument();
      expect(onCardAction.mock.calls).toEqual([[timeCard, action]]);
    }
  });

  it("an unconfirmed card says to check Invoyer and never books on one click", async () => {
    const onCardAction = vi.fn(async () => {});
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          answer="told"
          chats={[]}
          aside={[]}
          settings={[]}
          items={cardWaitingItems([{ ...timeCard, unconfirmedAt: "2026-12-19T11:30:00.000Z" }], gt)}
          now={NOW}
          onCardAction={onCardAction}
          onApproveSettings={async () => {}}
          onDismissNotice={async () => {}}
        />
      );
    }
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText(/did not confirm the last write/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Review entry" }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(onCardAction).not.toHaveBeenCalled();
  });

  it("a notice from a chat opens it without dismissing; Dismiss is its own button", async () => {
    const onDismissNotice = vi.fn(async () => {});
    const notice: HarnessWaitingServerItem = {
      kind: "notice",
      id: "thread t1: smoke-pass",
      title: "JKLM-595 · smoke-pass",
      body: "Step 3 needs you",
      threadId: "thread-1",
      since: "2026-12-19T11:00:00.000Z",
    };
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          answer="told"
          chats={[]}
          aside={[]}
          settings={[]}
          items={serverWaitingItems([notice], [], [], EnvironmentId.make("env-1"), gt)}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={onDismissNotice}
        />
      );
    }
    await using _screen = await render(<Probe />, { router: "/waiting" });
    await userEvent.click(page.getByRole("button", { name: "Open chat" }));
    expect(onDismissNotice).not.toHaveBeenCalled();
  });

  it("a notice can be read whole at any width, and other rows stay one line", async () => {
    const notice = (id: string, body: string, threadId: string | null = null) =>
      ({
        kind: "notice",
        id,
        title: `ABC-042: ${id}`,
        body,
        threadId,
        since: "2026-12-19T11:00:00.000Z",
      }) satisfies HarnessWaitingServerItem;
    const long = `The folder of ABC-042 stays: ${"shop-admin has changes that are not committed; ".repeat(4)}`;
    const items: ReadonlyArray<HarnessWaitingServerItem> = [
      notice("long", long),
      notice("chat", long, "thread-1"),
      notice("short", "Why."),
      { kind: "parked", ticket: "ABC-045", questions: 3, units: [long], threadId: "thread-2" },
    ];
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          answer="told"
          chats={[]}
          aside={[]}
          settings={[]}
          items={serverWaitingItems(items, [], [], EnvironmentId.make("env-1"), gt)}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={async () => {}}
        />
      );
    }
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await using screen = await render(<Probe />, { router: "/waiting" });
    const textOf = (id: string) => {
      const row = screen.container.querySelector(`[data-harness-waiting-item="${id}"]`)!;
      const text = [...row.querySelectorAll("p")].find((p) => p.textContent.includes(" · "))!;
      const at = text.getBoundingClientRect();
      return {
        cut: text.scrollWidth > text.clientWidth,
        height: row.getBoundingClientRect().height,
        width: at.width,
        top: at.top - row.getBoundingClientRect().top,
      };
    };
    // The second is the smallest the app's window gets.
    for (const width of [1440, 400]) {
      await page.viewport(width, 900);
      for (const id of ["notice:long", "notice:chat"]) {
        const { cut, height, width: read } = textOf(id);
        expect([id, cut], `${width}`).toEqual([id, false]);
        expect(height).toBeGreaterThan(36);
        expect(read).toBeGreaterThanOrEqual(240);
      }
      expect(textOf("parked:ABC-045")).toMatchObject({ cut: true, height: 36 });
    }
    await page.viewport(1440, 900);
    const { height, top } = textOf("parked:ABC-045");
    expect(textOf("notice:short")).toMatchObject({ cut: false, height, top });
  });

  it("dismisses a chat's notice only from its own Dismiss button", async () => {
    const onDismissNotice = vi.fn(async () => {});
    const notice: HarnessWaitingServerItem = {
      kind: "notice",
      id: "thread t1: smoke-pass",
      title: "JKLM-595 · smoke-pass",
      body: "Step 3 needs you",
      threadId: "thread-1",
      since: "2026-12-19T11:00:00.000Z",
    };
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          answer="told"
          chats={[]}
          aside={[]}
          settings={[]}
          items={serverWaitingItems([notice], [], [], EnvironmentId.make("env-1"), gt)}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={onDismissNotice}
        />
      );
    }
    await using _screen = await render(<Probe />);
    await userEvent.click(page.getByRole("button", { name: "Dismiss" }));
    await vi.waitFor(() => expect(onDismissNotice).toHaveBeenCalledWith("thread t1: smoke-pass"));
  });
});
