import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type ThreadIssueLink } from "@t3tools/contracts";
import type {
  HarnessOwnerCard,
  HarnessSettingsCard,
  HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useGT } from "gt-react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture } from "~/test-fixtures";

import { render } from "../../../../test/render";
import { visibleWaitingItems, waitingCounts, type WaitingItem } from "./waitingModel";
import {
  cardWaitingItems,
  pullRequestWaitingItems,
  serverWaitingItems,
  useWaitingItems,
} from "./waitingSources";
import { WaitingView } from "./WaitingView";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const DRAFT_TEXT = "Hi Loreta,\n<b>bold</b> <img src=x onerror=alert(1)> stays text.";

const timeCard: HarnessOwnerCard = {
  id: "card-time",
  threadId: "thread-brc",
  ticketCode: "BRC-2497",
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
  threadId: "thread-brc",
  ticketCode: "BRC-2497",
  createdAt: "2026-12-19T11:00:00.000Z",
  unconfirmedAt: null,
  proposal: { kind: "clientDraft", label: "Reply on the widget", text: DRAFT_TEXT },
  seen: "seen-draft",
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
  const onDismissNotice = vi.fn(async () => {});
  const ui = (
    <WaitingView
      items={ITEMS}
      now={NOW}
      onCardAction={onCardAction}
      onApproveSettings={onApproveSettings}
      onDismissNotice={onDismissNotice}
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
    expect(onCardAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: "card-time", seen: "seen-time" }),
      "accept",
    );

    await userEvent.click(screen.getByRole("button", { name: "Review draft" }));
    const draftDialog = page.getByRole("dialog");
    await expect.element(draftDialog.getByText("Reply to the client on BRC-2497")).toBeVisible();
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

  it("shows the server's board, sign-off and setup items and pull requests waiting on review", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const pullRequest = (number: number, isDraft: boolean) => ({
      host: "github.com",
      repository: "karolis/shop",
      number,
      url: `https://github.com/karolis/shop/pull/${number}`,
      source: "agent" as const,
      linkedAt: "2026-12-19T09:00:00.000Z",
      stack: null,
      snapshot: {
        state: "open" as const,
        title: isDraft ? "Draft work" : "Checkout fix",
        headBranch: "fix/checkout",
        baseBranch: "main",
        isDraft,
        updatedAt: "2026-12-19T10:00:00.000Z",
        syncedAt: "2026-12-19T10:00:00.000Z",
        reviewDecision: "review-required" as const,
      },
    });
    const shells = [
      {
        environmentId,
        id: ThreadId.make("thread-ism"),
        archivedAt: null,
        issues: [{ tracker: "invoyer", key: "ISM-130", displayKey: "ISM-130" }],
        pullRequests: [pullRequest(48, false), pullRequest(49, true)],
      },
    ] as const;
    const server: ReadonlyArray<HarnessWaitingServerItem> = [
      { kind: "parked", ticket: "KAS-042", questions: 2, units: ["U3", "U5"], threadId: "coord" },
      {
        kind: "signoff",
        signoff: "smoke-pass",
        token: "3f9a1c0e",
        threadId: "thread-ism",
        since: "2026-12-19T11:48:00.000Z",
      },
      { kind: "invoyerDisconnected" },
      { kind: "mergedBranch", ticket: "KAS-042", branch: "unit/u3", threadId: "coord" },
      {
        kind: "notice",
        id: "accounts_dry:x",
        title: "Every account is out of room",
        body: "A session waits.",
        threadId: null,
        since: "2026-12-19T11:00:00.000Z",
      },
    ];
    const onDismissNotice = vi.fn(async () => {});
    function Probe() {
      const gt = useGT();
      const items = [
        ...serverWaitingItems(server, shells as never, environmentId, gt),
        ...pullRequestWaitingItems(shells as never, gt),
      ];
      return (
        <WaitingView
          items={items}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={onDismissNotice}
        />
      );
    }
    await using screen = await render(<Probe />);
    await expect.element(page.getByText(/2 parked questions/)).toBeVisible();
    await expect.element(page.getByText(/Testing passed · confirm to unlock push/)).toBeVisible();
    await expect.element(page.getByText(/Invoyer is not connected/)).toBeVisible();
    await expect.element(page.getByText(/Merged branch can be deleted/)).toBeVisible();
    await expect.element(page.getByText(/#48 · Checkout fix/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("Draft work");
    // An owner notice shows its own words and leaves only on the owner's click.
    await expect.element(page.getByText(/Every account is out of room/)).toBeVisible();
    expect(onDismissNotice).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await vi.waitFor(() => expect(onDismissNotice).toHaveBeenCalledWith("accounts_dry:x"));
  });

  it("names a session's Invoyer ticket on everything it waits with, never another tracker's issue", async () => {
    const environmentId = EnvironmentId.make("env-a");
    const github = { tracker: "github", key: "14", displayKey: "#14" } as ThreadIssueLink;
    const invoyer = {
      tracker: "invoyer",
      key: "ISM-131",
      displayKey: "ISM-131",
    } as ThreadIssueLink;
    const shell = (id: string, issues: ReadonlyArray<ThreadIssueLink>) => ({
      ...makeThreadFixture({ id: ThreadId.make(id), environmentId, title: id }),
      issues,
      hasPendingApprovals: true,
      pullRequests: [
        {
          repository: "karolis/shop",
          number: 48,
          linkedAt: "2026-12-19T09:00:00.000Z",
          snapshot: {
            state: "open",
            title: "Checkout fix",
            isDraft: false,
            updatedAt: null,
            reviewDecision: "review-required",
          },
        },
      ] as never,
    });
    const signoff = (threadId: string): HarnessWaitingServerItem => ({
      kind: "signoff",
      signoff: "smoke-pass",
      token: "3f9a1c0e",
      threadId,
      since: "2026-12-19T11:48:00.000Z",
    });
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, [
          shell("asks", [github, invoyer]),
          shell("signs", [github, invoyer]),
          shell("other", [github]),
        ]),
      ],
    });
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    let items: ReadonlyArray<WaitingItem> = [];
    function Probe() {
      items = useWaitingItems(
        { cards: [], settings: [], items: [signoff("signs")] } as never,
        environmentId,
      );
      return null;
    }
    await using _screen = await render(
      <RegistryContext value={registry}>
        <Probe />
      </RegistryContext>,
    );
    expect(items.map((item) => [item.id.split(":")[0], item.ticket])).toEqual([
      ["thread", "ISM-131"],
      ["thread", null],
      ["signoff", "ISM-131"],
      ["pr", "ISM-131"],
      ["pr", "ISM-131"],
      ["pr", null],
    ]);
  });

  it("lists settings a session waits on with what holds up coding, under its ticket", async () => {
    const environmentId = EnvironmentId.make("env-a");
    const shell = (id: string, code: string, archivedAt: string | null = null) => ({
      ...makeThreadFixture({ id: ThreadId.make(id), environmentId, title: id }),
      issues: [{ tracker: "invoyer", key: code, displayKey: code } as ThreadIssueLink],
      archivedAt,
    });
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, [
          shell("held", "AKR-052"),
          shell("held-too", "AKR-053"),
          shell("closed", "AKR-054", "2026-12-19T11:00:00.000Z"),
        ]),
      ],
    });
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    const card = (folder: string, threadIds: ReadonlyArray<string>) => ({
      ...settingsCard,
      folder,
      threadIds,
    });
    const merged: HarnessWaitingServerItem = {
      kind: "mergedBranch",
      ticket: "AKR-050",
      branch: "feature/AKR-050-1",
      threadId: "held",
    };
    let items: ReadonlyArray<WaitingItem> = [];
    function Probe() {
      items = useWaitingItems(
        {
          cards: [],
          settings: [
            card("~/Code/akr", ["closed", "held", "held-too"]),
            card("~/Code/old", ["closed"]),
          ],
          items: [{ kind: "chromeDisconnected" }, merged],
        } as never,
        environmentId,
      );
      return null;
    }
    await using _screen = await render(
      <RegistryContext value={registry}>
        <Probe />
      </RegistryContext>,
    );
    const settings = items.filter((entry) => entry.action.type === "settings");
    expect(
      settings.map((entry) => [entry.group, entry.filter, entry.ticket, entry.detail]),
    ).toEqual([
      ["coding", "gates", "AKR-052", "~/Code/akr · AKR-053"],
      ["setup", "setup", null, "~/Code/old"],
    ]);
    const { counts, decisions, setup } = waitingCounts(items);
    expect([decisions, counts.gates]).toEqual([1, 1]);
    // The filter's number is the number of rows it lists.
    expect(counts.setup).toBe(setup);
    expect(visibleWaitingItems(items, "setup")).toHaveLength(3);
  });

  it("counts no decision for sessions that wait and go on by themselves", async () => {
    const notice = (id: string, threadId: string | null = null): HarnessWaitingServerItem => ({
      kind: "notice",
      id,
      title: id,
      body: "Its own words.",
      threadId,
      since: "2026-12-19T11:00:00.000Z",
    });
    const server = [
      notice("claude_unreachable"),
      notice("accounts_dry:held", "held"),
      // The session gave up, or an agent asks: only the owner moves these on.
      notice("push:held", "held"),
      notice("thread held: smoke-pass click", "held"),
    ];
    let items: ReadonlyArray<WaitingItem> = [];
    function Probe() {
      items = serverWaitingItems(server, [], EnvironmentId.make("env-a"), useGT());
      return null;
    }
    await using _screen = await render(<Probe />);
    expect(items.map((item) => [item.group, item.filter])).toEqual([
      ["setup", "setup"],
      ["setup", "setup"],
      ["coding", "questions"],
      ["coding", "questions"],
    ]);
    const { counts, decisions, setup } = waitingCounts(items);
    expect([decisions, setup, counts.questions, counts.setup]).toEqual([2, 2, 2, 2]);
    // Each still leaves on the owner's click.
    expect(
      items.map((item) => (item.action.type === "notice" ? item.action.id : item.dismissNotice)),
    ).toEqual(server.map((item) => item.kind === "notice" && item.id));
  });

  it("an unconfirmed card says to check Invoyer and never books on one click", async () => {
    const onCardAction = vi.fn(async () => {});
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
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
    await userEvent.click(page.getByRole("button", { name: "Book 1.5h" }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(onCardAction).not.toHaveBeenCalled();
  });

  it("a notice from a chat opens it without dismissing; Dismiss is its own button", async () => {
    const onDismissNotice = vi.fn(async () => {});
    const notice: HarnessWaitingServerItem = {
      kind: "notice",
      id: "thread t1: smoke-pass",
      title: "INVR-595 · smoke-pass",
      body: "Step 3 needs you",
      threadId: "thread-1",
      since: "2026-12-19T11:00:00.000Z",
    };
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          items={serverWaitingItems([notice], [], EnvironmentId.make("env-1"), gt)}
          now={NOW}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={onDismissNotice}
        />
      );
    }
    await using _screen = await render(<Probe />, { router: "/waiting" });
    await userEvent.click(page.getByRole("button", { name: "Open in chat" }));
    expect(onDismissNotice).not.toHaveBeenCalled();
  });

  it("dismisses a chat's notice only from its own Dismiss button", async () => {
    const onDismissNotice = vi.fn(async () => {});
    const notice: HarnessWaitingServerItem = {
      kind: "notice",
      id: "thread t1: smoke-pass",
      title: "INVR-595 · smoke-pass",
      body: "Step 3 needs you",
      threadId: "thread-1",
      since: "2026-12-19T11:00:00.000Z",
    };
    function Probe() {
      const gt = useGT();
      return (
        <WaitingView
          items={serverWaitingItems([notice], [], EnvironmentId.make("env-1"), gt)}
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
