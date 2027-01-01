import { RegistryContext } from "@effect/atom-react";
import { sidebarSessions, ticketStepsOn } from "@t3tools/client-runtime/harness/ticket-groups";
import {
  applySteps,
  ownersChats,
  type StepsAnswer,
  ticketsAnswer,
} from "@t3tools/client-runtime/harness/next-steps";
import { nextMorning } from "@t3tools/client-runtime/harness/step-reply";
import type { AllTests } from "@t3tools/client-runtime/harness/tests";
import { shortAsk } from "@t3tools/client-runtime/harness/step-copy";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture } from "~/test-fixtures";

import { chatStep, chatStepMap } from "../../../../test/chatSteps";
import { act, render } from "../../../../test/render";
import { harnessTest, testChecks } from "../../../../test/tests";
import { HarnessSidebar } from "../shell/HarnessSidebar";
import { testsAtom } from "../tests/testsData";
import { TodayView } from "../today/TodayView";
import { WaitingView } from "../waiting/WaitingView";
import { chatStepsAtom } from "./nextSteps";
import { NextStepBar } from "./NextStepBar";

const environmentId = EnvironmentId.make("environment-test");
const refOf = (id: string) => scopeThreadRef(environmentId, ThreadId.make(id));

const pullRequest = {
  host: "github.com",
  repository: "example/shop",
  number: 1,
  url: "https://github.com/example/shop/pull/1",
  source: "agent",
  linkedAt: "2026-12-22T12:56:40.000Z",
  stack: null,
  snapshot: {
    state: "open",
    title: "Greeting script",
    headBranch: "chore/JKLM-598-greet-check",
    baseBranch: "main",
    isDraft: false,
    updatedAt: null,
    syncedAt: "2026-12-22T12:56:40.000Z",
    // The repository asks for no review, so nothing but the rule can tell it waits.
    reviewDecision: null,
  },
};

const chat = (id: string, code: string, title: string, extra: object = {}) =>
  ({
    ...makeThreadFixture({ id: ThreadId.make(id), environmentId, title: `${code} ${title}` }),
    issues: [{ tracker: "invoyer", key: code, displayKey: code, title } as ThreadIssueLink],
    ...extra,
  }) as EnvironmentThreadShell;

const ASK: HarnessNextStep = {
  kind: "ask",
  ask: "Start the test now?",
  recap: "Coding is done. The review found nothing.",
  actions: ["Start test", "Later today"],
  canMerge: false,
};
const HERE = new Set([environmentId]);
// Chats like those of the day when Today said "Nothing waits on you".
const SHELLS = [
  chat("merge", "JKLM-598", "Greeting script with a check", { pullRequests: [pullRequest] }),
  chat("ask", "JKLM-598-1", "Greet a second name"),
  chat("paused", "ABC-052", "Collect the coupon texts"),
  chat("busy", "ABC-005", "Delivery price by place"),
  chat("done", "ABC-004", "Match the product lists"),
];
const CHATS: ReadonlyArray<HarnessChatStep> = [
  chatStep(
    "merge",
    { kind: "merge", pullRequest: 1, stage: 8, files: 2, lines: 15 },
    { since: "2026-12-22T12:57:00.000Z" },
  ),
  chatStep("ask", ASK, { since: "2026-12-22T13:04:00.000Z" }),
  chatStep(
    "paused",
    { kind: "stage", stage: 7, stageLabel: "Ready for testing", failed: false, note: null },
    { since: "2026-12-22T12:45:00.000Z" },
  ),
  chatStep("busy", { kind: "working", plan: { step: 2, of: 4, name: "Write the price rules" } }),
  chatStep("done", { kind: "done" }),
];

const NO_TESTS: AllTests = { tests: [], read: new Set(), old: new Set() };
const withChats = (
  chats: ReadonlyArray<HarnessChatStep>,
  ui: ReactNode,
  tests: AllTests = NO_TESTS,
) => {
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, SHELLS),
      ...SHELLS.map((shell) =>
        Atom.initialValue(environmentThreadShells.quietThreadShellAtom(refOf(shell.id)), shell),
      ),
      Atom.initialValue(chatStepsAtom, chatStepMap(chats)),
      Atom.initialValue(testsAtom, tests),
    ],
  });
  return <RegistryContext value={registry}>{ui}</RegistryContext>;
};

const texts = (container: Element, selector: string) =>
  [...container.querySelectorAll(selector)].map((element) => element.textContent);

function FourPlaces({
  chats = CHATS,
  answer = "told",
}: {
  readonly chats?: ReadonlyArray<HarnessChatStep>;
  readonly answer?: StepsAnswer;
}) {
  const steps = chatStepMap(chats);
  const { waiting } = ownersChats(SHELLS, steps, HERE);
  const sessions = sidebarSessions(SHELLS, steps, HERE);
  const ticket = (code: string, stage: number) => ({
    code,
    title: code,
    stage,
    stageLabel: null,
    blockedReason: null,
    project: null,
    severityLabel: null,
    dailyStatusLabel: null,
    finished: false,
    authorizationConfirmed: true,
  });
  return (
    <>
      <div data-place="sidebar" className="flex h-150 w-62.5">
        <HarnessSidebar badges={{ waiting: waiting.length }} sessions={sessions} />
      </div>
      <div data-place="waiting">
        <WaitingView
          answer={answer}
          chats={waiting}
          aside={[]}
          items={[]}
          settings={[]}
          now={Date.parse("2026-12-22T13:10:00.000Z")}
          onCardAction={async () => {}}
          onApproveSettings={async () => {}}
          onDismissNotice={async () => {}}
        />
      </div>
      <div data-place="today">
        <TodayView
          dayLabel="Tuesday, December 22"
          answer={answer}
          chats={waiting}
          steps={ticketStepsOn(HERE, SHELLS, steps)}
          sessions={[]}
          tickets={[
            ticket("ABC-005", 6),
            ticket("JKLM-598", 8),
            ticket("JKLM-598-1", 7),
            ticket("ABC-052", 7),
            ticket("ABC-121", 2),
          ]}
          ticketsFailure={null}
          onRetryTickets={() => {}}
        />
      </div>
      <div data-place="chat">
        {SHELLS.map((shell) => (
          <NextStepBar key={shell.id} threadRef={refOf(shell.id)} />
        ))}
      </div>
    </>
  );
}

describe("Next step", () => {
  it("shows the owner's three waiting chats, the same step in all four places", async () => {
    await using screen = await render(withChats(CHATS, <FourPlaces />));
    const place = (name: string) => screen.container.querySelector(`[data-place="${name}"]`)!;
    await expect.element(page.getByText("Working on step 2 of 4")).toBeVisible();

    const sidebar = place("sidebar");
    expect(texts(sidebar, "[data-harness-sidebar-session]")).toEqual([
      "ABC-052Start the test",
      "JKLM-598Merge",
      "JKLM-598-1Start the test",
      expect.stringContaining("ABC-0"),
      expect.stringContaining("ABC-0"),
    ]);
    // Counted once: the badge says it.
    expect(sidebar.textContent).not.toContain("wait on you");
    expect(texts(sidebar, '[data-harness-nav="waiting"]')).toEqual(["Waiting on you3"]);
    // Colour is never the only sign: the row's name says the step.
    await expect
      .element(
        page.getByRole("link", {
          name: "JKLM-598 Greeting script with a check · Merge pull request 1 · waits on you",
        }),
      )
      .toBeVisible();

    const rows = [
      expect.stringMatching(/^JKLM-598-1 · [^·]+Start the test now\? · Coding is done\./u),
      expect.stringMatching(/^ABC-052 · [^·]+Start the test(?! ·)/u),
      expect.stringMatching(
        /^JKLM-598 · [^·]+Merge pull request 1 · 2 files, 15 lines\. Merging also/u,
      ),
    ];
    expect(texts(place("waiting"), "[data-harness-chat-step]")).toEqual(rows);
    expect(texts(place("today"), "[data-harness-chat-step]")).toEqual(rows);
    for (const name of ["waiting", "today"]) {
      expect(place(name).querySelector("h2")?.textContent).toBe("3 chats wait on you");
    }
    // Those that wait stand in the top list alone.
    expect(texts(place("today"), "[data-harness-ticket-step]")).toEqual([
      "",
      "Working · Write the price rules",
    ]);

    const bars = [...place("chat").querySelectorAll<HTMLElement>("[data-harness-next-step]")];
    expect(bars.map((bar) => bar.dataset.harnessNextStep)).toEqual([
      "merge",
      "ask",
      "stage",
      "working",
      "done",
    ]);
    expect(bars.map((bar) => bar.classList.contains("from-warning-subtle"))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    // One line of 34 px when there is nothing for the owner.
    expect(bars[3]!.getBoundingClientRect().height).toBe(34);
  });

  it("a live step that stopped at a command is red and first, and its chat has the command whole", async () => {
    const liveStopped = { computer: "Mac B", command: "ssh app 'rm -r  old'" };
    const stopped = {
      kind: "stage",
      stage: 11,
      stageLabel: "Shipped",
      failed: false,
      note: null,
      liveStopped,
    } as const;
    const chats = [
      chatStep("ask", ASK),
      chatStep("paused", stopped, { since: "2026-12-22T12:00:00.000Z" }),
    ];
    await using screen = await render(withChats(chats, <FourPlaces chats={chats} />));
    const place = (name: string) => screen.container.querySelector(`[data-place="${name}"]`)!;
    const title = "Stopped: a command you didn't allow";
    for (const name of ["waiting", "today"]) {
      const row = place(name).querySelector("[data-harness-chat-step]")!;
      expect(row.textContent).toContain(title);
      expect([...row.querySelectorAll("button")].map((one) => one.textContent)).toEqual(["Look"]);
    }
    const bar = [...place("chat").querySelectorAll("[data-harness-next-step]")].find((one) =>
      one.textContent!.includes(title),
    )!;
    expect(bar.querySelector("[data-harness-stopped-at]")!.textContent).toBe(liveStopped.command);
    expect([...bar.querySelectorAll("button")].map((one) => one.textContent)).toEqual([
      "Ask me again",
    ]);
  });

  it.each([
    ["works", { kind: "working", plan: null }, []],
    ["is held", { kind: "held", reason: "limit" }, []],
    ["waits for its units", { kind: "units", titles: ["Cart"] }, []],
    ["asks something else", ASK, ["Start test", "Later today"]],
  ] as const)(
    "a stopped live step stands everywhere, with its buttons, while its chat %s",
    async (_what, step, own) => {
      const liveStopped = { computer: "Mac B", command: "ssh app 'rm -r old'" };
      const chats = [chatStep("paused", { ...step, liveStopped } as HarnessNextStep)];
      const test = harnessTest("accepted", {
        ticket: "ABC-052",
        liveStep: {
          computer: "Mac B",
          state: "stopped",
          since: "2026-12-22T12:00:00.000Z",
          canStopCommands: true,
        },
      });
      const { environmentId } = refOf("paused");
      const tests: AllTests = {
        tests: [{ environmentId, test }],
        read: new Set([environmentId]),
        old: new Set(),
      };
      await using screen = await render(withChats(chats, <FourPlaces chats={chats} />, tests));
      const place = (name: string) => screen.container.querySelector(`[data-place="${name}"]`)!;
      for (const name of ["waiting", "today"]) {
        expect(place(name).querySelector("[data-harness-chat-step]")?.textContent).toContain(
          "Stopped: a command you didn't allow · On Mac B",
        );
      }
      expect(texts(place("sidebar"), '[data-harness-nav="waiting"]')).toEqual(["Waiting on you1"]);
      const bar = place("chat").querySelector("[data-harness-next-step]")!;
      expect(texts(bar, "button")).toEqual([...own, "Leave it", "Ask me again"]);
    },
  );

  it("a stuck chat waits on the owner in all four places, and says what to do", async () => {
    const reason = "Its last turn was cut off but has not ended. Press Stop in it.";
    const chats = [chatStep("paused", { kind: "stuck", reason })];
    await using screen = await render(withChats(chats, <FourPlaces chats={chats} />));
    const place = (name: string) => screen.container.querySelector(`[data-place="${name}"]`)!;
    const row = `ABC-052 · Collect the coupon textsThis chat is stuck waiting · ${reason}`;
    for (const name of ["waiting", "today"]) {
      expect(place(name).querySelector("h2")?.textContent).toBe("1 chat waits on you");
      const shown = place(name).querySelector("[data-harness-chat-step]");
      expect(shown?.textContent).toContain(row);
      expect(texts(shown!, "button")).toEqual(["Open chat"]);
    }
    expect(texts(place("sidebar"), '[data-harness-nav="waiting"]')).toEqual(["Waiting on you1"]);
    const session = place("sidebar").querySelector('[data-harness-sidebar-session="paused"]');
    expect(session?.textContent).toBe("ABC-052Stuck waiting");
    expect(session?.querySelector(".rounded-sm")?.classList).toContain("bg-warning");
    expect(place("today").querySelector('[data-harness-ticket-step="stuck"]')).toBeNull();
    const bar = place("chat").querySelector("[data-harness-next-step]");
    expect(bar?.textContent).toBe(`This chat is stuck waiting${reason}`);
    expect(bar?.classList).toContain("from-warning-subtle");
  });

  it.each([
    ["test-ok", "Your check, about 2 minutes", "Check it"],
    ["go-live", "Put it live", "Look"],
  ] as const)(
    "a question about a test, %s, leads from every list to its pictures",
    async (signoff, title, action) => {
      const chats = [
        chatStep("ask", {
          kind: "request",
          request: "questions",
          questions: 1,
          signoff,
          minutes: 2,
        }),
      ];
      await using screen = await render(withChats(chats, <FourPlaces chats={chats} />));
      await expect.element(screen.getByRole("button", { name: action }).first()).toBeVisible();
      for (const place of ["waiting", "today"]) {
        const row = screen.container.querySelector(`[data-place="${place}"]`)!;
        expect(row.textContent).toContain(title);
        const button = [...row.querySelectorAll("button")].find(
          (entry) => entry.textContent === action,
        )!;
        await act(() => screen.router!.navigate({ to: "/" }));
        await act(() => button.click());
        expect(screen.router!.state.location).toMatchObject({
          pathname: "/environment-test/ask",
          search: { sessionTab: "testing" },
        });
      }
    },
  );

  it("the sidebar says how far a ticket's test is, instead of only that its chat works", async () => {
    const tests: AllTests = {
      tests: [
        {
          environmentId,
          test: harnessTest("fixing", {
            ticket: "ABC-005",
            record: { checks: testChecks("ppfwww") },
          }),
        },
        // Done, so the chat's own words count again.
        { environmentId, test: harnessTest("live", { ticket: "JKLM-598-1" }) },
      ],
      read: new Set([environmentId]),
      old: new Set(),
    };
    const chats = [
      chatStep("busy", { kind: "working", plan: null }),
      chatStep("ask", { kind: "working", plan: null }),
    ];
    await using screen = await render(withChats(chats, <FourPlaces chats={chats} />, tests));
    await expect.element(screen.getByText("Fixing, try 1 of 3")).toBeVisible();
    const row = (id: string) =>
      screen.container.querySelector(`[data-harness-sidebar-session="${id}"]`)!.textContent;
    expect(row("busy")).toBe("ABC-005Fixing, try 1 of 3");
    expect(row("ask")).toBe("JKLM-598-1Working");
  });

  it("a pull request that builds on another offers no Merge, and names the one before it", async () => {
    const blocked = (reason: "buildsOn" | "mergedBase", on: number | null) =>
      chatStep("ask", { kind: "mergeBlocked", pullRequest: 2, reason, on });
    const chats = [blocked("buildsOn", 1)];
    await using screen = await render(withChats(chats, <FourPlaces chats={chats} />));
    const place = (name: string) => screen.container.querySelector(`[data-place="${name}"]`)!;
    const title = "Pull request 2 can’t be merged yet";
    const detail = "Merge PR #1 first";
    for (const name of ["waiting", "today"]) {
      const row = place(name).querySelector("[data-harness-chat-step]")!;
      expect(row.textContent).toContain(`${title} · ${detail}`);
      expect(texts(row, "button")).toEqual(["Open chat"]);
    }
    expect(
      place("sidebar").querySelector('[data-harness-sidebar-session="ask"]')?.textContent,
    ).toContain("Merge PR #1 first");
    const bar = () => place("chat").querySelector("[data-harness-next-step]");
    expect(bar()?.textContent).toBe(`${title}${detail}`);
    expect(page.getByRole("button", { name: "Merge" }).query()).toBeNull();

    const late = [blocked("mergedBase", null)];
    await screen.rerender(withChats(late, <FourPlaces chats={late} />));
    expect(bar()?.textContent).toBe(`${title}Its base is a branch that is already merged.`);
  });

  it("a step that only the chat can take has one button for it, where the owner reads it", async () => {
    const none = { kind: "none", recap: null, reportsTo: null } as const;
    {
      // One at rest that has nothing to say has no bar either.
      await using screen = await render(
        withChats([chatStep("ask", none)], <NextStepBar threadRef={refOf("ask")} />),
      );
      expect(screen.container.textContent).toBe("");
    }
    for (const [step, title, button] of [
      [
        { kind: "mergeBlocked", pullRequest: 2, reason: "checks", on: null },
        "Pull request 2 can’t be merged yet",
        "Fix it",
      ],
      [{ kind: "unblock", reason: "2 parked questions" }, "Unblock this ticket", "Ask me"],
      [{ ...none, parked: true }, "Not live yet", "Put it live"],
      [{ ...none, commandsWait: true }, "Merged, the commands wait", "Put it live"],
      [{ ...none, waitsForChecks: 2 }, "Waits for checks", null],
    ] as const) {
      const chats = [chatStep("ask", step)];
      await using screen = await render(withChats(chats, <FourPlaces chats={chats} />));
      const bar = screen.container.querySelector('[data-place="chat"] [data-harness-next-step]')!;
      expect(bar.textContent).toContain(title);
      expect(texts(bar, "button")).toEqual(button === null ? [] : [button]);
      const row = screen.container.querySelector('[data-place="waiting"] [data-harness-chat-step]');
      // What the owner parked themself does not wait on them.
      expect(row === null).toBe(step.kind === "none");
      // This window may only read: a list then leads to the chat, as for every answer.
      if (row !== null) expect(texts(row, "button")).toEqual(["Open chat"]);
    }
  });

  it("draws an agent's words as text, keeps long ones inside, and leaves a question to its card", async () => {
    const long = `<b>Ship</b> ${"a very long question that goes on ".repeat(12)}?`;
    const bar = (step: HarnessNextStep, rest = {}) =>
      withChats(
        [chatStep("ask", step, rest)],
        <div style={{ width: 340 }}>
          <NextStepBar threadRef={refOf("ask")} />
        </div>,
      );
    await using screen = await render(
      bar({ ...ASK, ask: long, recap: long, actions: ["<i>Yes</i> ".repeat(12), "No"] }),
    );
    const region = page.getByRole("region", { name: "Next step" });
    await expect.element(region).toBeVisible();
    expect(region.element().querySelector("b, i")).toBeNull();
    expect(region.element().textContent).toContain("<b>Ship</b>");
    expect(region.element().scrollWidth).toBeLessThanOrEqual(region.element().clientWidth);

    await screen.rerender(
      bar({ kind: "request", request: "questions", questions: 2, signoff: null }),
    );
    await expect.element(region).not.toBeInTheDocument();
    await screen.rerender(bar(ASK, { asideUntil: INDEFINITE_SNOOZE_UNTIL }));
    await expect.element(region.getByText("Put aside", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Bring back" })).toBeVisible();
    expect(page.getByRole("button", { name: "Start test" }).query()).toBeNull();

    // A turn that failed leaves the step as it is, and says so.
    await screen.rerender(
      bar({ kind: "stage", stage: 1, stageLabel: "Not started", failed: true, note: null }),
    );
    await expect.element(region.getByText("Its last turn failed.", { exact: true })).toBeVisible();
    await expect.element(region.getByText("Continue the brainstorm")).toBeVisible();
    await expect.element(region.getByRole("button", { name: "Continue" })).toBeVisible();
  });

  it("never says that nothing waits before the server told it", async () => {
    await using screen = await render(withChats([], <FourPlaces chats={[]} />));
    const headings = () =>
      ["waiting", "today"].map(
        (name) => screen.container.querySelector(`[data-place="${name}"] h2`)?.textContent,
      );
    expect(headings()).toEqual(["Nothing waits on you", "Nothing waits on you"]);
    for (const [answer, heading] of [
      ["reading", "Reading the chats…"],
      ["partial", "Not every ticket could be read"],
      ["silent", "No answer about your chats"],
      ["lost", "Connection lost"],
    ] as const) {
      await screen.rerender(withChats([], <FourPlaces chats={[]} answer={answer} />));
      expect(headings()).toEqual([heading, heading]);
    }
    // What it was told before stays, marked as old.
    await screen.rerender(withChats(CHATS, <FourPlaces answer="lost" />));
    expect(headings()).toEqual(["3 chats wait on you", "3 chats wait on you"]);
    expect(
      page
        .getByText("The connection is lost; this is what waited before.", { exact: false })
        .elements(),
    ).toHaveLength(2);
  });

  it("a ticket that is not read yet, or can't be, is no answer either", () => {
    const unread = (failed: boolean) =>
      chatStep(`unread-${failed}`, { kind: "unread", ticket: "JKLM-598", failed });
    const answers = [[], [unread(true)], [unread(true), unread(false)]].map((chats) =>
      ticketsAnswer(chatStepMap([...CHATS, ...chats])),
    );
    expect(answers).toEqual(["told", "partial", "reading"]);
  });

  it("follows the server's changes, and starts over when it says so", () => {
    const [merge, ask, paused] = CHATS as [HarnessChatStep, HarnessChatStep, HarnessChatStep];
    const first = applySteps(new Map([["left", paused]]), {
      reset: true,
      steps: [merge, ask],
      gone: [],
    });
    expect([...first.keys()]).toEqual(["merge", "ask"]);
    const next = applySteps(first, { reset: false, steps: [paused], gone: ["merge"] });
    expect([...next.keys()]).toEqual(["ask", "paused"]);
    expect(next.get("ask")).toBe(ask);
  });

  it("shortens a question to its first words", () => {
    expect(
      ["Connect Chrome, then start the test", "Start the test now?", "Use v1.2 or v2?", "Go?"].map(
        shortAsk,
      ),
    ).toEqual(["Connect Chrome", "Start the test", "Use v1.2 or v2", "Go?"]);
  });

  it("Later lasts until the next morning, also after midnight", () => {
    const local = (iso: string) => new Date(iso).toLocaleString("sv-SE");
    expect(local(nextMorning(new Date(2026, 11, 22, 15, 0)))).toBe("2026-12-23 09:00:00");
    expect(local(nextMorning(new Date(2026, 11, 23, 0, 30)))).toBe("2026-12-23 09:00:00");
    expect(local(nextMorning(new Date(2026, 11, 23, 8, 50)))).toBe("2026-12-24 09:00:00");
  });
});
