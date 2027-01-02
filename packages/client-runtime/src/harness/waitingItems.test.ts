import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { LIVE_STEP_THREAD } from "@t3tools/contracts/harnessSessions";
import type { HarnessOwnerCard } from "@t3tools/contracts/harnessWaiting";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { chatShell } from "./fixtures.ts";
import { suggestedInTurn, suggestions, waitingItems, type WaitingSource } from "./waitingItems.ts";

const MAC_A = EnvironmentId.make("mac-a");
const MAC_B = EnvironmentId.make("mac-b");

const card = (ticketCode: string): HarnessOwnerCard => ({
  id: "card-1",
  threadId: "chat",
  ticketCode,
  createdAt: "2026-12-22T09:00:00.000Z",
  unconfirmedAt: null,
  proposal: {
    kind: "timeEntry",
    hours: 1.5,
    description: "Checked the widget.",
    chain: null,
    runningTotal: null,
  },
  seen: "seen-1",
});
const source = (
  environmentId: EnvironmentId,
  computer: string,
  held: Partial<WaitingSource>,
): WaitingSource => ({ environmentId, computer, items: [], cards: [], settings: [], ...held });

describe("what waits over all computers", () => {
  it("keeps two computers' cards of the same id apart, each with its own computer", () => {
    const items = waitingItems(
      {
        sources: [
          source(MAC_A, "Mac A", {
            cards: [card("ABC-160")],
            items: [{ kind: "chromeDisconnected" }],
          }),
          source(MAC_B, "Mac B", { cards: [card("ABC-161")] }),
        ],
        waiting: [],
        shells: [],
      },
      mSource,
    );
    expect(items.map((item) => [item.key, item.environmentId, item.computer, item.ticket])).toEqual(
      [
        ["mac-a:card:card-1", MAC_A, "Mac A", "ABC-160"],
        ["mac-b:card:card-1", MAC_B, "Mac B", "ABC-161"],
        // Bookkeeping of every computer comes before setup.
        ["mac-a:setup:chrome", MAC_A, "Mac A", null],
      ],
    );
  });

  it("shows a proposed task's title exactly as it goes out", () => {
    const proposal = {
      kind: "task",
      title: "Speed up /smoke-test",
      description: "",
      parentCode: null,
      project: { id: 1, name: "Shop" },
    } as const;
    const items = waitingItems(
      {
        sources: [source(MAC_A, "Mac A", { cards: [{ ...card("ABC-160"), proposal }] })],
        waiting: [],
        shells: [],
      },
      mSource,
    );
    expect(items.map((item) => item.detail)).toEqual(["Speed up /smoke-test"]);
  });

  it("a notice that names its chat keeps the chat's name as it is", () => {
    const notice = (id: string, title: string, threadId: string | null) =>
      ({ kind: "notice", id, title, body: "", threadId, since: "2026-12-29T09:00:00Z" }) as const;
    const items = [
      notice("a", "Smoke test stopped: ABC-1 Smoke test chamber", "chat"),
      notice("b", "Smoke test stopped: another", "chat"),
      notice("c", "Smoke PASS needed", null),
    ];
    const shells = [chatShell("chat", { environmentId: MAC_A, title: "ABC-1 Smoke test chamber" })];
    const sources = [source(MAC_A, "Mac A", { items })];
    expect(
      waitingItems({ sources, waiting: [], shells }, mSource).map(({ title }) => title),
    ).toEqual([
      "Test stopped: ABC-1 Smoke test chamber",
      "Test stopped: another",
      "Test PASS needed",
    ]);
  });

  it("a notice about a live step names its chat, and stands under no ticket", () => {
    const threadId = `${LIVE_STEP_THREAD}1`;
    const title = "Live step of ABC-160";
    const issues = [{ tracker: "invoyer", key: "ABC-160", displayKey: "ABC-160", title: "Shop" }];
    const items = [
      {
        kind: "notice",
        id: "push:1",
        title: `Stuck waiting: ${title}`,
        body: "Write in it.",
        threadId,
        since: "2026-12-29T09:00:00Z",
      } as const,
    ];
    const shells = [
      chatShell("own", { environmentId: MAC_A, issues: issues as never }),
      chatShell(threadId, { environmentId: MAC_A, title, issues: issues as never }),
    ];
    const [item] = waitingItems(
      { sources: [source(MAC_A, "Mac A", { items })], waiting: [], shells },
      mSource,
    );
    expect([item?.ticket, item?.title]).toEqual([null, `Stuck waiting: ${title}`]);
    expect(item?.action).toMatchObject({ type: "thread", thread: { threadId } });
  });

  it("opens a computer's chat there, and only its own chats hide its folder", () => {
    const settings = [{ folder: "~/Code/shop", sources: [], seen: "seen-1", threadIds: ["chat"] }];
    const parked = {
      kind: "parked",
      ticket: "ABC-160",
      questions: 2,
      units: ["U1"],
      threadId: "chat",
    } as const;
    const items = waitingItems(
      {
        sources: [
          source(MAC_A, "Mac A", { settings }),
          source(MAC_B, "Mac B", { settings, items: [parked] }),
        ],
        waiting: [],
        shells: [chatShell("chat", { environmentId: MAC_A })],
      },
      mSource,
    );
    expect(items.map((item) => [item.key, item.action.type])).toEqual([
      ["mac-b:parked:ABC-160", "thread"],
      ["mac-b:settings:~/Code/shop", "settings"],
    ]);
    expect(items[0]!.action).toMatchObject({ thread: { environmentId: MAC_B, threadId: "chat" } });
  });
});

describe("suggested sessions", () => {
  const suggested = (id: string, rest: Partial<HarnessOwnerCard> = {}): HarnessOwnerCard => ({
    ...card("ABC-160"),
    id,
    proposal: {
      kind: "session",
      title: id,
      why: "Because.",
      prompt: "Do it.",
      place: "newTicket",
      project: { id: 1, name: "Shop" },
      repository: null,
    },
    ...rest,
  });
  const NOW = Date.parse("2026-12-29T18:00:00.000Z");
  const MORNING = "2026-12-30T07:00:00.000Z";
  const states = (cards: ReadonlyArray<HarnessOwnerCard>, now = NOW, shells = [chatShell("x")]) =>
    suggestions([source(MAC_A, "Mac A", { cards })], shells, now).map(({ card: { id }, state }) => [
      id,
      state,
    ]);

  it("are no part of the list that is counted", () => {
    const sources = [
      source(MAC_A, "Mac A", { cards: [suggested("s1"), card("ABC-160")] }),
      source(MAC_B, "Mac B", { cards: [suggested("s1")] }),
    ];
    expect(waitingItems({ sources, waiting: [], shells: [] }, mSource).map(({ id }) => id)).toEqual(
      ["card:card-1"],
    );
    // Two computers' cards of one id stay apart, each with its own computer.
    expect(
      suggestions(sources, [], NOW).map(({ key, environmentId }) => [key, environmentId]),
    ).toEqual([
      ["mac-a:card:s1", MAC_A],
      ["mac-b:card:s1", MAC_B],
    ]);
  });

  it("stand under the answer of the turn that made them", () => {
    const cards = [
      suggested("s1", { threadId: "chat", runId: "run-1" }),
      suggested("s2", { threadId: "chat", runId: "run-2" }),
      suggested("s3", { threadId: "other", runId: "run-1" }),
      { ...card("ABC-160"), runId: "run-1" },
    ];
    expect(suggestedInTurn(cards, "chat", "run-1").map(({ id }) => id)).toEqual(["s1"]);
  });

  it("put aside come back up in the morning", () => {
    const aside = [suggested("s1", { asideUntil: MORNING })];
    expect(states(aside)).toEqual([["s1", "aside"]]);
    expect(states(aside, Date.parse(MORNING))).toEqual([["s1", "open"]]);
  });

  it("name their chat once started, also one the owner opened from the ticket", () => {
    const made = suggested("s1", { started: { code: "ABC-171", threadId: null } });
    expect(states([made])).toEqual([["s1", "ticket"]]);
    const opened = chatShell("chat-171", {
      environmentId: MAC_A,
      issues: [{ tracker: "invoyer", key: "ABC-171" }] as never,
    });
    expect(states([made], NOW, [opened])).toEqual([["s1", "started"]]);
    // A live step only runs under the ticket's code.
    const lineage = { ...opened.lineage, rootThreadId: `${LIVE_STEP_THREAD}1` as never };
    expect(states([made], NOW, [{ ...opened, lineage }])).toEqual([["s1", "ticket"]]);
    // A chat of the same ticket on another computer is not this one's.
    expect(states([made], NOW, [{ ...opened, environmentId: MAC_B }])).toEqual([["s1", "ticket"]]);
    const [started] = suggestions(
      [
        source(MAC_B, "Mac B", {
          cards: [suggested("s2", { started: { code: "ABC-160", threadId: "child" } })],
        }),
      ],
      [],
      NOW,
    );
    expect(started).toMatchObject({
      state: "started",
      chat: { environmentId: MAC_B, threadId: "child" },
    });
  });

  it("come newest first", () => {
    const at = (hour: string) => ({ createdAt: `2026-12-29T${hour}:00:00.000Z` });
    expect(states([suggested("old", at("08")), suggested("new", at("12"))])).toEqual([
      ["new", "open"],
      ["old", "open"],
    ]);
  });
});
