import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DeviceBootError,
  DeviceHostId,
  DeviceId,
  DeviceNotFoundError,
  DeviceOperationError,
} from "@t3tools/contracts/device";
import {
  type HarnessTest,
  type HarnessTestCheckState,
  type HarnessTestLiveStep,
  type HarnessTestQuestion,
  type HarnessTestRecord,
  type HarnessTestSecurity,
  HarnessTestsError,
  type HarnessTestState,
} from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  isBandInHeading,
  liveCheckPictures,
  isAboutLiveList,
  refusedAnswer,
  simulatorFailure,
  startedAgo,
  testBands,
  testCard,
  testRow,
  testsHeading,
} from "./testCard.ts";

const STATES: Record<string, HarnessTestCheckState> = {
  p: "passed",
  t: "testing",
  f: "fixing",
  w: "waiting",
};
const checks = (states: string, tries = 1) =>
  [...states].map((state, place) => ({
    n: place + 1,
    title: `Check ${place + 1}`,
    state: STATES[state]!,
    note: null,
    picture: null,
    tries: state === "f" ? tries : 0,
  }));

const RECORD: HarnessTestRecord = {
  title: "Hide one brand in the second shop",
  computer: "Mac B",
  startedAt: "2026-12-29T13:46:00Z",
  readyAt: "2026-12-29T14:00:00Z",
  screen: true,
  noScreenReason: null,
  risky: false,
  riskReasons: [],
  checks: checks("pppppp"),
  pictures: [{ file: "menu.png", caption: "Brand menu now", pair: "menu", side: "now" }],
  faultsFixed: 1,
  minutes: 2,
  repo: "example/shop",
  branch: "fix/ABC-330",
  ask: [
    { do: "Open the brand menu", see: "Kokkur is not in the list" },
    { do: "Open the Lithuanian shop", see: "Kokkur is still there" },
  ],
  address: { url: "https://mac-a.example.ts.net/", account: null },
  noAddressReason: null,
  installer: null,
  simulator: null,
  decided: ["Old links to its products open their category."],
  notTested: ["How soon search engines drop the pages."],
  rejected: [],
  security: { state: "clear", by: "codex", found: 0, fixed: 0, open: [], known: 0, note: null },
  goesLive: "Merges pull request 412. The shop updates itself.",
  pullRequest: { number: 412, url: null },
  commit: null,
  tree: null,
  base: "main",
  live: null,
  liveJob: null,
};

const LIVE = ["Works, put it live", "Works, not live yet", "Not right"];
const asks = (
  options: ReadonlyArray<string> = LIVE,
  kind: HarnessTestQuestion["kind"] = "test-ok",
  text = "ABC-330 is tested. test-ok aaaaaaaaaaaa",
): HarnessTestQuestion => ({
  kind,
  threadId: ThreadId.make("chat"),
  requestId: RuntimeRequestId.make("request"),
  askedAt: "2026-12-29T14:00:00Z",
  text,
  options,
});
const PARKED = asks(["Put it live", "Not yet"], "go-live", "Put it live now?");
const COMMANDS = {
  ...PARKED,
  text: "Put it live now?\nCommands on the live system:\n  ssh app 'bin/reload'",
};

const test = (
  state: HarnessTestState | null,
  question: HarnessTestQuestion | null = null,
  record: Partial<HarnessTestRecord> = {},
): HarnessTest => ({
  ticket: "ABC-330",
  run: "3f9a2c1e",
  state,
  updatedAt: "2026-12-29T14:00:00Z",
  revision: "r1",
  question,
  record: { ...RECORD, ...record },
});
const NEWER: HarnessTest = { ...test("ready"), record: null };

const row = (at: HarnessTest) => testRow(at, mSource);
const card = (at: HarnessTest) => testCard(at, mSource)!;

const STOPPED = "Stopped: a command you didn't allow";
const step = (
  state: HarnessTestLiveStep["state"],
  over: Partial<HarnessTestLiveStep> = {},
): HarnessTestLiveStep => ({
  computer: "Mac B",
  state,
  since: "2026-12-29T14:05:00Z",
  ...over,
});

describe("a row of the list", () => {
  const read = (at: HarnessTest) => {
    const { group, state, verb } = row(at);
    return [group, state.text, state.tone, verb?.label ?? null, verb?.kind ?? null];
  };

  it("says in words how far the test is, and has one way on at most", () => {
    expect(read(test("ready", asks()))).toEqual([
      "waits",
      "6 of 6 passed",
      "good",
      "Check it",
      "main",
    ]);
    expect(read(test("fixing", null, { checks: checks("ppfwww") }))).toEqual([
      "tested",
      "Fixing, try 1 of 3",
      "warning",
      "Watch",
      "plain",
    ]);
    expect(read(test("testing", null, { checks: checks("ppptww") }))).toEqual([
      "tested",
      "Testing 4 of 6",
      "now",
      "Watch",
      "plain",
    ]);
    expect(read(test("live"))).toEqual(["done", "Live, checked", "good", "Pictures", "plain"]);
    expect(read(test("stopped"))).toEqual(["done", "Stopped", "plain", "Pictures", "plain"]);
    expect(read(test("live", null, { screen: false, pictures: [] }))).toEqual([
      "done",
      "Live, checked",
      "good",
      "Open",
      "plain",
    ]);
  });

  it("says that the commands wait as long as some have not run, not that it is live", () => {
    const left = { commands: true as const };
    const waiting = [test("accepted"), test("liveOwed")].map((of) => {
      const at = { ...of, liveStep: step("waiting", left) };
      return [row(at).state.text, card(at).headline];
    });
    expect(waiting.flat()).toEqual(waiting.flat().map(() => "Merged, the commands wait"));
    expect(row({ ...test("liveOwed"), liveStep: step("stopped", left) }).state.text).toBe(STOPPED);
  });

  it("puts a live step that stopped at a command first, with the command as it is", () => {
    const stoppedAt = { command: "ssh app 'rm -r old'", ran: ["ssh app 'bin/reload'"] };
    const halted = {
      ...test("liveOwed"),
      liveStep: step("stopped", { stoppedAt, canStopCommands: true }),
    };
    const bands = testBands(
      [test("liveBad"), test("ready", asks()), halted].map((one) => ({
        environmentId: EnvironmentId.make("env"),
        test: one,
      })),
      0,
      mSource,
    );
    expect(bands.map(({ title, tone }) => [title, tone])).toEqual([
      [STOPPED, "bad"],
      ["Live, a check failed", "bad"],
      ["Waits on you", "warning"],
    ]);
    expect(testsHeading(bands, true, mSource)).toBe("1 ticket stopped on the way live");
    expect(card(halted).headline).toBe(STOPPED);
    expect(card(halted).liveStep).toMatchObject({
      detail: "On Mac B",
      stoppedAt,
      canTakeBack: true,
    });
    // Asked again, the question is what counts.
    expect(row({ ...halted, question: COMMANDS }).group).toBe("waits");
  });

  it("is done only when it is live and checked, or stopped", () => {
    const at = (state: HarnessTestLiveStep["state"], of: HarnessTestState) => ({
      ...test(of),
      liveStep: step(state),
    });
    const merged = { ...test("accepted"), merged: true as const };
    const shown = (at: HarnessTest) => {
      const [group, text, , verb] = read(at);
      return [group, text, verb, row(at).verb?.opens];
    };
    expect(
      [
        test("live"),
        test("stopped"),
        at("waiting", "accepted"),
        at("running", "accepted"),
        at("waiting", "liveOwed"),
        merged,
        at("stopped", "accepted"),
        at("unknown", "accepted"),
        test("liveOwed"),
        test("accepted"),
        test("liveBad"),
      ].map(shown),
    ).toEqual([
      ["done", "Live, checked", "Pictures", "test"],
      ["done", "Stopped", "Pictures", "test"],
      ["tested", "Waits for Mac B", "Pictures", "test"],
      ["tested", "Live step on Mac B", "Pictures", "test"],
      ["tested", "Live, partly checked", "Pictures", "test"],
      ["tested", "Merged, no live check yet", "Pictures", "test"],
      ["halted", STOPPED, "Look", "test"],
      ["waits", "Not known if it is live", "Open chat", "chat"],
      ["waits", "Live, partly checked", "Open chat", "chat"],
      ["parked", "Not live yet", "Pictures", "test"],
      ["broken", "Live, a check failed", "Open chat", "chat"],
    ]);
  });

  it("says why a yes put nothing live, and that its chat goes on by itself", () => {
    const notLive = {
      reason: "checks" as const,
      text: "Its checks failed.",
      next: "The chat asks again.",
      since: "2026-12-29T14:05:00Z",
    };
    const reason = { text: `${notLive.text} ${notLive.next}`, tone: "warning" };
    const ended = [test("ready"), test("accepted")].map((one) => ({ ...one, notLive }));
    const quiet = ["tested", "Did not go live", "warning", "Open chat", "plain"];
    expect(ended.map(read)).toEqual([quiet, quiet]);
    const told = { headline: "It did not go live", reason, check: null };
    expect(ended.map(card)).toMatchObject([told, told]);
    // The next question is what counts then.
    expect(read({ ...test("ready", asks()), notLive })[0]).toBe("waits");
    expect(card({ ...test("ready", asks()), notLive }).reason).toBeNull();
  });

  it("offers no yes to commands that can't stand in their box", () => {
    const labels = (text: string) =>
      card(test("accepted", { ...COMMANDS, text })).answers.map(({ label }) => label);
    expect(labels(COMMANDS.text)).toEqual(["Put it live", "Not yet"]);
    expect(labels(COMMANDS.text.replace("?\n", "? Sign-off: "))).toEqual(["Not yet"]);
  });

  it("names the computer that runs the commands of the second question", () => {
    const { runsOn } = card(test("accepted", { ...COMMANDS, runsOn: "Mac B" }));
    expect(runsOn).toBe("The commands run on Mac B.");
    expect(card(test("accepted", COMMANDS)).runsOn).toBeNull();
  });

  it("says in red what failed on the live system, once", () => {
    const note = "The basket shows no price.";
    const live = { state: "bad" as const, from: "Mac B", note, owed: [], at: null };
    const bad = test("liveBad", null, { live, decided: [], notTested: [] });
    expect(row(bad)).toMatchObject({
      reason: { text: `Mac B: ${note}`, tone: "bad" },
      state: { tone: "bad" },
    });
    expect(card(bad)).toMatchObject({
      reason: { text: `Mac B: ${note}`, tone: "bad" },
      headline: "Live, a check failed",
      remarks: [],
    });
    expect(card(test("live", null, { live: { ...live, state: "good" } }))).toMatchObject({
      reason: null,
      remarks: [{ title: "Checked live from Mac B", texts: [note] }, {}, {}],
    });
  });

  it("does not say that a test waits for the owner while nothing is asked", () => {
    expect(read(test("ready"))).toEqual(["tested", "6 of 6 passed", "good", "Pictures", "plain"]);
    expect(read(test("notRight"))).toEqual(["tested", "Not right", "warning", "Watch", "plain"]);
  });

  it("has a parked one by itself, with its one button; a risky one waits for the second OK", () => {
    expect(read(test("accepted", PARKED))).toEqual([
      "parked",
      "Not live yet",
      "plain",
      "Look",
      "second",
    ]);
    expect(read(test("accepted", PARKED, { risky: true }))).toEqual([
      "waits",
      "Not live yet",
      "plain",
      "Look",
      "main",
    ]);
  });

  it("one with commands waits for the second OK, before anything is merged", () => {
    expect(read(test("accepted", COMMANDS))).toEqual([
      "waits",
      "Not live yet",
      "plain",
      "Look",
      "main",
    ]);
    expect(card(test("accepted", COMMANDS))).toMatchObject({
      headline: "Put it live now?",
      commands: ["ssh app 'bin/reload'"],
      goesLive: RECORD.goesLive,
      // The owner has just answered about these.
      check: null,
    });
  });

  it("a merged one waits for the owner's word on the commands, and never reads as not live yet", () => {
    const merged = { merged: true } as const;
    expect(read({ ...test("accepted", COMMANDS), ...merged })).toEqual([
      "waits",
      "Merged, the commands wait",
      "warning",
      "Look",
      "main",
    ]);
    // A risky one that somebody merged on its host: no commands wait there.
    expect(read({ ...test("accepted", PARKED, { risky: true }), ...merged })).toEqual([
      "waits",
      "Merged, no live check yet",
      "plain",
      "Look",
      "main",
    ]);
    expect(read({ ...test("accepted"), ...merged })).toEqual([
      "tested",
      "Merged, no live check yet",
      "plain",
      "Pictures",
      "plain",
    ]);
  });

  it("one whose commands the owner left after the merge is not live yet, and waits on nobody", () => {
    const taken = { ...test("accepted"), merged: true as const, commandsWait: true as const };
    expect(read(taken)).toEqual([
      "parked",
      "Merged, the commands wait",
      "warning",
      "Look",
      "second",
    ]);
    expect(card(taken)).toMatchObject({ headline: "Merged, the commands wait", check: null });
  });

  it("one whose answer waits for the checks of its pull request asks nothing of the owner", () => {
    const held = { label: "Works, put it live", since: "2026-12-29T14:05:00Z" };
    const kept = [
      test("ready", { ...asks(), held }),
      test("accepted", { ...PARKED, held }, { risky: true }),
    ];
    const quiet = ["tested", "Waits for checks", "plain", "Open", "plain"];
    expect(kept.map(read)).toEqual([quiet, quiet]);
  });

  it("shows only the state of one that a newer version wrote, and still that it waits", () => {
    expect(row(NEWER)).toEqual({
      group: "tested",
      title: null,
      newer: "This test was written by a newer version",
      state: { text: "Tested", tone: "good" },
      bar: [],
      tally: null,
      reason: null,
      verb: null,
    });
    expect(row(test("ready")).newer).toBeNull();
    expect(read({ ...NEWER, question: asks() })).toEqual([
      "waits",
      "Tested",
      "good",
      "Check it",
      "main",
    ]);
    // Whether it is risky can't be read, so it is not put away as parked.
    expect(read({ ...NEWER, state: "accepted", question: PARKED })[0]).toBe("waits");
    expect(read({ ...NEWER, state: null }).slice(0, 3)).toEqual(["tested", "Not known", "plain"]);
  });

  it("counts what is there, also while the record is thin", () => {
    const text = (at: HarnessTest) => row(at).state.text;
    expect(text(test("testing", null, { checks: [] }))).toBe("Testing");
    expect(text(test("fixing", null, { checks: checks("ppp") }))).toBe("Fixing");
    expect(text(test("fixing", null, { checks: checks("pf", 3) }))).toBe("Fixing, try 3 of 3");
    // Between two checks none is marked: the next one is on.
    expect(text(test("testing", null, { checks: checks("ppwwww") }))).toBe("Testing 3 of 6");
    expect(text(test("testing", null, { checks: checks("pppppp") }))).toBe("6 of 6 passed");
    expect(text(test("ready", null, { checks: [] }))).toBe("Tested");
    expect(row(test("ready", null, { checks: checks("ppw") })).state).toEqual({
      text: "2 of 3 passed",
      tone: "warning",
    });
  });

  it("has one block per check, and the count in words", () => {
    expect(row(test("fixing", null, { checks: checks("pfw") })).bar).toEqual([
      "passed",
      "fixing",
      "waiting",
    ]);
    expect(row(test("live", null, { faultsFixed: 0 })).tally).toBe("6 of 6");
    expect(row(test("live")).tally).toBe("6 of 6 · 1 fault fixed");
    expect(row(test("live", null, { faultsFixed: 2 })).tally).toBe("6 of 6 · 2 faults fixed");
  });
});

describe("what the agent sees while it tests", () => {
  const seen = (states: string, pictures: ReadonlyArray<string | null>, saved = RECORD.pictures) =>
    card(
      test("testing", null, {
        checks: checks(states).map((check, place) => ({
          ...check,
          picture: pictures[place] ?? null,
        })),
        pictures: saved,
      }),
    ).latest;

  it("is the picture of the check it is at, else the last one it took", () => {
    expect(seen("pft", ["1.png", "2.png"])).toBe("2.png");
    expect(seen("ptw", ["1.png", "2.png", "3.png"])).toBe("2.png");
    expect(seen("ptw", ["1.png"])).toBe("1.png");
    // Asked for in another order: a check passed once and is not tested again.
    expect(seen("tpp", [null, "2.png", "3.png"])).toBe("3.png");
    expect(seen("tw", [])).toBe("menu.png");
    expect(seen("tw", [], [])).toBeNull();
  });

  it("is not shown once all is tested", () => {
    expect(card(test("ready", asks())).latest).toBeNull();
  });
});

describe("the page of a test", () => {
  it("says which answer is kept until the checks are through, and why one was not carried out", () => {
    const held = { label: "Works, put it live", since: "2026-12-29T14:05:00Z" };
    const kept = card(test("ready", { ...asks(), held }));
    expect(kept).toMatchObject({
      headline: "Waits for checks",
      held: {
        title: "You said: Works, put it live",
        detail: "Goes live by itself once the checks are green.",
      },
      refused: null,
    });
    // Each other one still counts.
    expect(kept.answers.map(({ label }) => label)).toEqual(LIVE.slice(1));
    const refused = "A check of pull request 412 failed.";
    expect(card(test("ready", { ...asks(), refused }))).toMatchObject({
      headline: "Tested, ready for your check",
      group: "waits",
      held: null,
      refused,
    });
  });

  it("says before the first OK of one with commands that a second question follows", () => {
    const first = (options: ReadonlyArray<string>, second?: "commands" | "risky") =>
      card(test("ready", { ...asks(options), ...(second === undefined ? {} : { second }) }))
        .asksAgain;
    const again = "You are asked once more, with the commands.";
    expect(first(["Works, put it live", "Not right"], "commands")).toBe(again);
    expect(first(["Works", "Works, not live yet", "Not right"], "commands")).toBe(again);
    expect(first(["Works, live when Mac B is on", "Urgent, put it live now"], "commands")).toBe(
      again,
    );
    expect(first(["Works, put it live", "Not right"])).toBeNull();
    // What is away says so itself, and a risky one has its own line.
    expect(first(["Works, live when Mac B is on", "Not right"], "commands")).toBeNull();
    expect(first(["Works", "Not right"], "risky")).toBeNull();
  });

  it("opens with what the agent did", () => {
    expect(card(test("ready", asks()))).toMatchObject({
      headline: "Tested, ready for your check",
      about: ["1 fault found and fixed on the way"],
      passed: { text: "6 of 6 passed", tone: "good" },
      onTheWay: "1 fault fixed on the way",
    });
    expect(card(test("fixing", null, { checks: checks("ppfwww") }))).toMatchObject({
      headline: "I found a fault and am fixing it",
      about: ["Try 1 of 3", { startedAt: RECORD.startedAt }],
      passed: { text: "2 of 6 passed", tone: "plain" },
    });
    expect(card(test("testing", null, { checks: checks("ptww") })).headline).toBe(
      "I am testing it",
    );
    expect(card(test("ready")).headline).toBe("Tested");
    expect(card(test("accepted", PARKED)).headline).toBe("Not live yet");
    // Half of what would go live is done by then.
    expect(card({ ...test("accepted", COMMANDS), merged: true })).toMatchObject({
      headline: "Merged, the commands wait",
      goesLive: null,
      check: null,
    });
    expect(card(test("ready", asks(), { faultsFixed: 0 }))).toMatchObject({
      about: [],
      onTheWay: null,
    });
  });

  it("shows the owner's lines once it is tested, and the checks before that", () => {
    const { check, checks: listed } = card(test("ready", asks()));
    expect(check).toEqual({
      minutes: "about 2 minutes",
      lines: [
        { number: 1, do: "Open the brand menu", see: "Kokkur is not in the list" },
        { number: 2, do: "Open the Lithuanian shop", see: "Kokkur is still there" },
      ],
      open: {
        kind: "page",
        label: "Open test page · mac-a.example.ts.net",
        url: "https://mac-a.example.ts.net/",
        account: null,
      },
    });
    expect(listed).toBeNull();
    const testing = card(test("testing", null, { checks: checks("pt") }));
    expect(testing.check).toBeNull();
    expect(testing.checks).toHaveLength(2);
    expect(card(test("ready", asks(), { minutes: 1 })).check?.minutes).toBe("about 1 minute");
    expect(card(test("ready", asks(), { minutes: null })).check?.minutes).toBeNull();
  });

  it("shows the owner's lines only while they are asked for", () => {
    const lines = (at: HarnessTest) => card(at).check?.lines.length ?? null;
    // Also when it is asked again after "Not right", and for a risky one's second OK.
    const asked = [
      test("ready", asks()),
      test("ready"),
      test("notRight", asks()),
      test("accepted", PARKED, { risky: true }),
    ];
    expect(asked.map(lines)).toEqual([2, 2, 2, 2]);
    const answered = [
      test("accepted"),
      test("accepted", PARKED),
      test("notRight"),
      test("live"),
      test("liveOwed"),
      test("liveBad"),
      test("stopped"),
    ];
    expect(answered.map(lines)).toEqual(answered.map(() => null));
  });

  it("opens the test page only while there is one", () => {
    const simulator = {
      platform: "ios" as const,
      device: "device",
      name: "iPhone 17",
      app: "com.example.shop",
    };
    const open = (at: HarnessTest) => card(at).check?.open ?? null;
    expect(
      open(test("ready", asks(), { address: { url: "https://a.test/", account: "me@a.test" } })),
    ).toMatchObject({ account: "Sign in as me@a.test" });
    // Anything but a page is only told, never opened.
    const at = (url: string) => open(test("ready", asks(), { address: { url, account: null } }));
    expect(["javascript:alert(1)", "file:///etc/hosts", "no address"].map(at)).toEqual([
      { kind: "none", reason: "javascript:alert(1)" },
      { kind: "none", reason: "file:///etc/hosts" },
      { kind: "none", reason: "no address" },
    ]);
    expect(open(test("ready", asks(), { address: null, simulator }))).toEqual({
      kind: "simulator",
      label: "Open simulator",
      simulator,
    });
    expect(
      open(test("ready", asks(), { address: null, installer: { file: "App.dmg", version: null } })),
    ).toEqual({ kind: "installer", file: "App.dmg", version: null });
    expect(
      open(test("ready", asks(), { address: null, noAddressReason: "Mail can't be caught." })),
    ).toEqual({ kind: "none", reason: "Mail can't be caught." });
    expect(open(test("ready", asks(), { address: null }))).toBeNull();
    // It closes when the task is live or parked.
    expect(open(test("accepted", PARKED))).toBeNull();
    expect(open(test("live"))).toBeNull();
    expect(open(test("accepted", PARKED, { risky: true }))).toMatchObject({ kind: "page" });
  });

  it("says what was decided, what is not tested, and what the live site showed", () => {
    expect(card(test("ready", asks())).remarks).toEqual([
      { title: "I decided", texts: ["Old links to its products open their category."] },
      { title: "Not tested", texts: ["How soon search engines drop the pages."] },
    ]);
    const live = {
      state: "owed" as const,
      from: "Mac B",
      note: "The public pages are right.",
      owed: ["The order page waits for the Mac A."],
      at: null,
    };
    expect(
      card(
        test("liveOwed", null, {
          decided: [],
          notTested: [],
          rejected: ["A lock."],
          security: null,
          live,
        }),
      ).remarks,
    ).toEqual([
      { title: "Checked live from Mac B", texts: ["The public pages are right."] },
      { title: "Still to check live", texts: ["The order page waits for the Mac A."] },
      { title: "Review remarks I did not follow", texts: ["A lock."] },
    ]);
  });

  it("says at the buttons why the server offers no answer that puts it live", () => {
    const open = { ...RECORD.security!, state: "open" as const };
    const shown = (question: HarnessTestQuestion, security = RECORD.security) => {
      const { answers, securityHold } = card(test("ready", question, { security }));
      return [securityHold, answers.map(({ main, text }) => [text, main])];
    };
    const noLive = "Security review not finished";
    const kept = asks(LIVE.slice(1));
    const buttons = [
      ["Works, not live yet", true],
      ["Not right", false],
    ];
    expect(shown({ ...kept, noLive })).toEqual([{ text: noLive, tone: "warning" }, buttons]);
    expect(shown({ ...kept, noLive: "1 serious finding open" }, open)).toEqual([
      { text: "1 serious finding open", tone: "bad" },
      buttons,
    ]);
    // Put aside by the owner as no hole, the record still says "open": the server decides.
    expect(shown(asks(), open)).toEqual([
      null,
      [["Works, put it live", true], ...buttons.map(([text]) => [text, false])],
    ]);
  });

  it("says in one line how the security review ended", () => {
    const TESTED = "a".repeat(40);
    const review = (
      over: Partial<HarnessTestSecurity> | null,
      { state = "ready", question = asks() }: Partial<HarnessTest> = {},
    ) =>
      card(
        test(state, question, {
          commit: TESTED,
          security: over && {
            state: "clear",
            by: "codex",
            found: 0,
            fixed: 0,
            open: [],
            known: 0,
            note: null,
            ...over,
          },
        }),
      ).security;
    expect(review({})).toEqual({
      text: "Security: nothing open",
      tone: "plain",
      quiet: null,
      open: [],
    });
    expect(review({ found: 2, fixed: 2, by: "claude", known: 3 })).toMatchObject({
      text: "Security: 2 found and fixed, nothing open · checked by Claude",
      quiet: "3 older gaps in packages",
    });
    expect(review({ found: 3, fixed: 1, known: 1 })).toMatchObject({
      text: "Security: 3 found, 1 fixed, nothing open",
      quiet: "1 older gap in a package",
    });
    expect(review({ note: "Only smoke test files changed." })).toMatchObject({
      text: "Security: nothing open",
      quiet: "Only test files changed.",
    });
    const open = [
      { severity: "high", title: "An order opens without sign-in" },
      { severity: "", title: "A smoke test key is public" },
    ];
    // Nothing else about an open one, also not what the agent noted.
    expect(review({ state: "open", found: 3, fixed: 1, open, note: "See /cart?id=" })).toEqual({
      text: "Security: 2 serious findings open",
      tone: "bad",
      quiet: null,
      open: [open[0], { severity: "", title: "A test key is public" }],
    });
    expect(review({ state: "open", open: open.slice(1) })?.text).toBe(
      "Security: 1 serious finding open",
    );
    expect(review({ state: "open", found: 1 })?.text).toBe("Security: a serious finding is open");
    const unfinished = { text: "Security: not finished yet", tone: "warning" };
    expect(review({ state: "notRun", by: null, note: "No room left." })).toMatchObject({
      ...unfinished,
      quiet: "No room left.",
    });
    expect(review(null)).toMatchObject(unfinished);
    expect(review(null, { state: "accepted", question: PARKED })).toMatchObject(unfinished);
    // Of another commit than the tested one it says nothing about this test, nor does its note.
    const other = { commit: "b".repeat(40), found: 2, fixed: 2, known: 1, note: "All fine." };
    expect(review(other)).toEqual({ ...unfinished, quiet: null, open: [] });
    expect(review({ ...other, commit: TESTED })?.text).toBe(
      "Security: 2 found and fixed, nothing open",
    );
    // An open finding holds the test back all the same.
    expect(review({ ...other, state: "open", open })?.tone).toBe("bad");
    // Tests from before there was a review say nothing about one.
    expect(review(null, { state: "live", question: null })).toBeNull();
    // While it is tested again, what is known is about the content before.
    expect(review({ found: 1, fixed: 1 }, { state: "fixing", question: null })).toBeNull();
  });

  it("is null when a newer version wrote it", () => {
    expect(testCard(NEWER, mSource)).toBeNull();
  });
});

describe("the live step on another computer", () => {
  const at = (
    state: HarnessTestLiveStep["state"],
    standing: HarnessTestState = "accepted",
    over: Partial<HarnessTestLiveStep> = {},
  ): HarnessTest => ({
    ...test(standing),
    liveStep: { computer: "Mac A", state, since: "2026-12-29T14:10:00Z", ...over },
  });

  it("is told on the test's page, and in the list while the test itself says only that it is OK", () => {
    const seen = (one: HarnessTest) => [row(one).state, card(one).liveStep];
    expect(seen(at("waiting"))).toEqual([
      { text: "Waits for Mac A", tone: "plain" },
      {
        title: "Waits for your Mac A",
        detail: "Goes on once it is on.",
        tone: "warning",
        canTakeBack: false,
      },
    ]);
    expect(seen(at("running"))).toEqual([
      { text: "Live step on Mac A", tone: "now" },
      { title: "Mac A puts it live and checks it", detail: null, tone: "now", canTakeBack: false },
    ]);
    expect(seen(at("stopped"))).toEqual([
      { text: STOPPED, tone: "bad" },
      {
        title: STOPPED,
        detail: "On Mac A",
        tone: "bad",
        canTakeBack: false,
      },
    ]);
    expect(seen(at("unknown"))).toEqual([
      { text: "Not known if it is live", tone: "bad" },
      {
        title: "Not known whether it ran on Mac A",
        detail: "It went silent. The chat asks you.",
        tone: "bad",
        canTakeBack: false,
      },
    ]);
  });

  it("says what the owner answered, until something is asked again", () => {
    const answered = { label: "Works, live when Mac B is on", at: "2026-12-29T14:05:00Z" };
    const said = card({ ...test("ready"), answered });
    expect(said.headline).toBe("You said: Works, live when Mac B is on");
    expect(said.about[0]).toEqual({ saidAt: answered.at });
    expect(card({ ...test("ready", asks()), answered }).headline).toBe(
      "Tested, ready for your check",
    );
    expect(card(test("ready")).headline).toBe("Tested");
    const parked = { ...test("ready"), answered, parked: true as const };
    expect(card(parked)).toMatchObject({ headline: "Not live yet", group: "parked" });
  });

  it("can be taken back only while the server says so", () => {
    const canTakeBack = (row: HarnessTest) => card(row).liveStep?.canTakeBack;
    expect(canTakeBack(at("waiting", "accepted", { canTakeBack: true }))).toBe(true);
    expect(canTakeBack(at("waiting", "liveOwed", { canStopCommands: true }))).toBe(true);
    expect(canTakeBack(at("waiting"))).toBe(false);
    expect(canTakeBack(at("running"))).toBe(false);
  });

  it("says whether that computer is there", () => {
    const on = (state: "waiting" | "running", isOn: boolean) =>
      card(at(state, "accepted", { on: isOn })).liveStep?.detail;
    expect(on("waiting", true)).toBeNull();
    expect(on("waiting", false)).toBe("Goes on once it is on.");
    expect(on("running", true)).toBeNull();
    expect(on("running", false)).toBe("Not connected");
  });

  it("is only the rest once the ticket's computer put it live", () => {
    const owed = card(at("waiting", "liveOwed"));
    expect(owed.liveStep?.detail).toBe("Goes on once it is on.");
    expect(row(at("waiting", "liveOwed")).state.text).toBe("Live, partly checked");
    expect(card(at("running", "liveOwed")).liveStep?.title).toBe("Mac A does the rest");
  });

  it("leaves its pictures there, and says where they are", () => {
    const pictures = {
      environmentId: EnvironmentId.make("mac-a"),
      ticket: "ABC-330",
      run: "11111111",
    };
    const done = at("done", "live", { pictures });
    expect(card(done)).toMatchObject({
      liveStep: null,
      livePictures: {
        ...pictures,
        title: "Live, seen from Mac A",
        elsewhere: "The pictures are on Mac A.",
      },
    });
    expect(row(done).state.text).toBe("Live, checked");
    expect(card(test("live"))).toMatchObject({ liveStep: null, livePictures: null });
  });

  it("shows each picture of its check once, with a name of its own or its check's", () => {
    const named = { file: "a.png", caption: "Smoke test of the menu", pair: null, side: null };
    const live = (saved: HarnessTestRecord["pictures"], taken: ReadonlyArray<string | null>) =>
      liveCheckPictures(
        test("testing", null, {
          pictures: saved,
          checks: checks("p".repeat(taken.length)).map((check, place) => ({
            ...check,
            title: `Smoke test ${place + 1}`,
            picture: taken[place] ?? null,
          })),
        }),
      ).map(({ caption, file }) => [file, caption]);
    expect(live([], ["a.png", null, "b.png", "b.png"])).toEqual([
      ["a.png", "Test 1"],
      ["b.png", "Test 3"],
    ]);
    expect(live([named], ["a.png", "b.png"])).toEqual([
      ["a.png", "Test of the menu"],
      ["b.png", "Test 2"],
    ]);
    expect(live([], [null])).toEqual([]);
    expect(liveCheckPictures({ ...test("testing"), record: null })).toEqual([]);
  });
});

describe("the owner's answers", () => {
  const buttons = (question: HarnessTestQuestion | null, record: Partial<HarnessTestRecord> = {}) =>
    card(test("ready", question, record)).answers.map(
      ({ label, text, main, needsText }) =>
        `${label === text ? label : `${label} > ${text}`}${main ? " (main)" : ""}${needsText ? " (text)" : ""}`,
    );

  it("are the question's options and nothing else, in their order", () => {
    expect(buttons(asks())).toEqual([
      "Works, put it live (main)",
      "Works, not live yet",
      "Not right (text)",
    ]);
    expect(buttons(asks(["Works", "Works, not live yet", "Not right"]), { risky: true })).toEqual([
      "Works (main)",
      "Works, not live yet",
      "Not right (text)",
    ]);
    expect(buttons(PARKED)).toEqual(["Put it live (main)", "Not yet"]);
    expect(buttons(null)).toEqual([]);
  });

  it("change their words when the live computer is off, as the question says", () => {
    const off = asks(["Works, live when Mac A is on", "Urgent, put it live now", "Not right"]);
    expect(buttons(off)).toEqual([
      "Works, live when Mac A is on (main)",
      "Urgent, put it live now > Urgent, live now",
      "Not right (text)",
    ]);
  });

  it("say what the computer for live work being off means for them", () => {
    const WHEN_ON = "Works, live when Mac A is on";
    const away = (
      options: ReadonlyArray<string>,
      {
        kind = "test-ok" as HarnessTestQuestion["kind"],
        computer = "Mac B" as string | null,
        liveJob = null as HarnessTestRecord["liveJob"],
      } = {},
      over: Partial<NonNullable<HarnessTestQuestion["away"]>> = {},
    ) =>
      card(
        test(
          kind === "test-ok" ? "ready" : "accepted",
          { ...asks(options, kind), away: { computer: "Mac A", onlyThere: false, ...over } },
          { computer, liveJob },
        ),
      ).away;
    expect(away([WHEN_ON, "Urgent, put it live now", "Not right"])).toEqual({
      title: "Your Mac A is off",
      detail: "Urgent: Mac B puts it live, Mac A checks the rest later.",
    });
    expect(away([WHEN_ON, "Urgent, put it live now"], { computer: null })?.detail).toBe(
      "Urgent: Mac A checks the rest later.",
    );
    const onlyThere = { onlyThere: true };
    expect(away([WHEN_ON, "Not right"], {}, onlyThere)?.detail).toBe(
      "Only your Mac A can reach the live server.",
    );
    // Its commands take a question of their own, whoever can reach the server.
    const liveJob = { steps: ["npm run deploy"], checks: [], needs: [] };
    // As the server offers it when the ticket's computer can run them too.
    expect(away([WHEN_ON, "Urgent, put it live now", "Not right"], { liveJob })?.detail).toBe(
      "Urgent: Mac B puts it live, Mac A checks the rest later.",
    );
    // The answer itself says when it goes live.
    expect(away([WHEN_ON, "Not right"])).toEqual({ title: "Your Mac A is off", detail: null });
    const second = { kind: "go-live" as const };
    expect(away(["Not yet"], second, onlyThere)?.detail).toBe(
      "Only your Mac A can reach the live server.",
    );
    const both = ["Put it live", "Not yet"];
    expect(away(both, second, { waits: true })).toBeNull();
    const waiting = {
      ...PARKED,
      away: { computer: "Mac A", onlyThere: false, waits: true as const },
    };
    // Under the buttons, in place of what the merge does.
    expect(card(test("accepted", { ...waiting, runsOn: "Mac A" }))).toMatchObject({
      goesLive: "Goes live when Mac A is on",
      runsOn: null,
    });
    expect(away(both, second)?.detail).toBe("Mac B puts it live, Mac A checks the rest later.");
    // A project without a pull request: the chat puts it live itself.
    expect(away(LIVE, { computer: null })?.detail).toBe("It checks the rest later.");
    expect(away(LIVE, {}, onlyThere)?.detail).toBe("Only your Mac A can reach the live server.");
    // A risky one's first question puts nothing live yet; the second one says it.
    expect(away(["Works", "Works, not live yet", "Not right"])).toBeNull();
    expect(card(test("ready", asks())).away).toBeNull();
  });

  it("show a label they do not know as it is, never as the main one", () => {
    expect(buttons(asks(["Ship it to the moon", "Works, put it live", "Not right"]))).toEqual([
      "Ship it to the moon",
      "Works, put it live (main)",
      "Not right (text)",
    ]);
    expect(buttons(asks(["Works", "Works, put it live"]))).toEqual([
      "Works (main)",
      "Works, put it live",
    ]);
    expect(buttons(asks(["Ship it to the moon", "Not right"]))).toEqual([
      "Ship it to the moon",
      "Not right (text)",
    ]);
    expect(buttons(asks(["works, put it live", "Works, put it live "]))).toEqual([
      "works, put it live",
      "Works, put it live ",
    ]);
  });

  it("have under them how it goes live, and that a risky one is asked twice", () => {
    expect(card(test("ready", asks()))).toMatchObject({
      goesLive: "Merges pull request 412. The shop updates itself.",
      risky: null,
    });
    const into = (over: Partial<HarnessTestRecord> = {}) => card(test("ready", asks(), over)).into;
    expect(into()).toBe("Into main");
    // Whatever its agent wrote beside it.
    expect(into({ base: "production", goesLive: "Goes into main." })).toBe("Into production");
    expect(into({ base: null })).toBeNull();
    expect(card({ ...test("ready", asks()), merged: true }).into).toBeNull();
    expect(card(test("live")).into).toBeNull();
    const said = (goesLive: string, over: Partial<HarnessTestRecord> = {}) =>
      card(test("ready", asks(), { goesLive, ...over })).goesLive;
    // The answer says that already.
    expect(said("The merge puts it live.")).toBeNull();
    expect(said("Merges pull request 412.")).toBeNull();
    expect(said("The merge, then an upload.")).toBe("The merge, then an upload.");
    expect(said("The merge puts it live.", { risky: true })).toBe("The merge puts it live.");
    const risky = { risky: true, riskReasons: ["Payments", "Sign-in"] };
    expect(card(test("ready", asks(["Works", "Not right"]), risky)).risky).toBe(
      "Risky: Payments, Sign-in. You are asked once more before it goes live.",
    );
    expect(card(test("ready", asks(["Works"]), { risky: true })).risky).toBe(
      "Risky. You are asked once more before it goes live.",
    );
    // The second question is that one more time, and says itself what changes.
    const second = card(
      test(
        "accepted",
        asks(["Put it live", "Not yet"], "go-live", "Put it live now? Undo: revert."),
        risky,
      ),
    );
    expect(second.risky).toBeNull();
    expect(second.headline).toBe("Put it live now?");
    expect(second).toMatchObject({ asksBesides: "Undo: revert.", commands: [] });
    // Without a question nothing goes live.
    expect(card(test("live")).goesLive).toBeNull();
    expect(card(test("ready", asks())).asksBesides).toBeNull();
  });
});

it("the commands of the second question are told by themselves, as they run", () => {
  const second = (text: string) =>
    card(test("accepted", asks(["Put it live", "Not yet"], "go-live", text)));
  const commands = "Commands on the live system:\n  ssh app 'bin/smoke  --all'\n  artisan migrate";
  const token = "go-live origin/main aaaaaaaaaaaa";
  const listed = ["ssh app 'bin/smoke  --all'", "artisan migrate"];
  expect(second(`The smoke test is done.\n${commands}\nUndo: revert.\n${token}`)).toMatchObject({
    asksBesides: "The test is done.\nUndo: revert.",
    commands: listed,
  });
  // Its title, how it goes live and the link to it stand on the card already.
  const { goesLive } = RECORD;
  const link = "https://example.com/pull/412";
  const risk = "Risky: Payments. The host's checks were not read.";
  const full = `ABC-160: put it live now? ${goesLive}\n${risk}\n${link}\n${commands}`;
  expect(second(full)).toMatchObject({
    goesLive,
    asksBesides: risk,
    commands: listed,
  });
  // The script writes all of it on one line. An address of the live system stays.
  const page = "Undo: https://shop.example.com/undo";
  const line = `ABC-160: put it live now? ${goesLive} ${risk} ${link}\n${page}\n${commands}`;
  expect(second(line)).toMatchObject({ asksBesides: `${risk}\n${page}`, commands: listed });
  // Merged, the card no longer says how it goes live, so the question does.
  const merged = {
    ...test("accepted", asks(["Put it live"], "go-live", full)),
    merged: true as const,
  };
  expect(card(merged)).toMatchObject({ goesLive: null, asksBesides: `${goesLive}\n${risk}` });
  // Nor while it waits for the computer: the card has that in its place.
  const away = { computer: "Mac A", onlyThere: false, waits: true as const };
  const waits = { ...asks(["Put it live", "Not yet"], "go-live", full), away };
  expect(card(test("accepted", waits))).toMatchObject({
    goesLive: "Goes live when Mac A is on",
    asksBesides: `${goesLive}\n${risk}`,
  });
  // Nothing but its code is left: that says nothing to the owner.
  expect(second(`${commands}\n${token}`)).toMatchObject({ asksBesides: null, commands: listed });
  expect(card(test("ready", asks()))).toMatchObject({ asksBesides: null, commands: [] });
});

it("every answer that lets commands run says so, and only the one that puts it live is the main one", () => {
  const answers = (options: ReadonlyArray<string>, text: string) =>
    card(test("accepted", asks(options, "go-live", text))).answers.map(
      ({ label, main, runsCommands }) => [label, main, runsCommands],
    );
  const commands = "Put it live now?\nCommands on the live system:\n  ssh app bin/reload";
  expect(answers(["Works", "Put it live", "Not yet"], commands)).toEqual([
    ["Works", false, true],
    ["Put it live", true, true],
    ["Not yet", false, false],
  ]);
  expect(answers(["Put it live", "Not yet"], "Put it live now?")).toEqual([
    ["Put it live", true, false],
    ["Not yet", false, false],
  ]);
});

it.each([
  ["https://user:key@example.test/login", "example.test"],
  ["http://127.0.0.1:8123/", "127.0.0.1:8123"],
])("the test page %s is opened by the name of its host", (url, host) => {
  const { check } = card(test("ready", asks(), { address: { url, account: null } }));
  expect(check!.open).toMatchObject({ label: `Open test page · ${host}`, url });
});

it("an agent's words reach the owner without the old one, and without codes", () => {
  const written = card(
    test("ready", asks(), {
      title: "Smoke test of the menu",
      ask: [{ do: "Start the smoke test", see: "Smoke PASS" }],
      decided: ["Smoke ran twice."],
      notTested: ["Smoke test on the old phone."],
      rejected: ["More smoke tests."],
      pictures: [{ file: "a.png", caption: "The smoke test page", pair: null, side: null }],
      goesLive: "After the smoke test it merges.",
      noScreenReason: "Only a smoke run.",
    }),
  );
  expect(JSON.stringify(written)).not.toMatch(/smok/iu);
  const testing = card(
    test("fixing", null, {
      checks: [{ ...checks("f")[0]!, title: "Smoke test", note: "The smoke test fails." }],
    }),
  );
  expect(JSON.stringify(testing)).not.toMatch(/smok/iu);
  const risky = { risky: true, address: null, noAddressReason: "The smoke test copy sends mail." };
  const twice = [
    card(test("ready", asks(["Works"]), { ...risky, riskReasons: ["A smoke test pays."] })),
    card(test("accepted", asks(["Put it live"], "go-live", "Smoke PASS. Put it live now?"), risky)),
  ];
  expect(JSON.stringify(twice)).not.toMatch(/smok/iu);
  expect(row(test("ready", asks(), { title: "Smoke test of the menu" })).title).toBe(
    "Test of the menu",
  );
  // The title is the ticket's, and a client can sell what they like.
  const sold = test("ready", asks(), { title: "Smoked sausages" });
  expect([row(sold).title, card(sold).title]).toEqual(["Smoked sausages", "Smoked sausages"]);
});

describe("the list", () => {
  const NOW = Date.parse("2026-12-29T14:04:00Z");
  const at = (ticket: string, it: HarnessTest, updatedAt = it.updatedAt) => ({
    environmentId: EnvironmentId.make("mac-a"),
    test: { ...it, ticket, updatedAt },
  });
  const bands = (tests: ReadonlyArray<ReturnType<typeof at>>) => testBands(tests, NOW, mSource);
  const ALL = [
    at("ABC-1", test("live")),
    at("ABC-2", test("testing", null, { checks: checks("pt") })),
    at("ABC-3", test("ready", asks())),
    at("ABC-4", test("fixing", null, { checks: checks("pf") })),
  ];

  it("has a band for what waits, what goes on, what is not live yet and what is done", () => {
    expect(
      bands([...ALL, at("ABC-6", test("accepted", PARKED))]).map(({ title, note, tone, rows }) => [
        title,
        note,
        tone,
        rows.map((shown) => shown.at.test.ticket),
      ]),
    ).toEqual([
      ["Waits on you", null, "warning", ["ABC-3"]],
      ["In progress", null, "now", ["ABC-2", "ABC-4"]],
      ["Not live yet", null, "plain", ["ABC-6"]],
      ["Done", "last 7 days", "good", ["ABC-1"]],
    ]);
    expect(bands([ALL[0]!]).map(({ title }) => title)).toEqual(["Done"]);
  });

  it("puts a live check that failed on top, in red, however old it is", () => {
    const bad = at("ABC-5", test("liveBad"), "2026-12-01T14:00:00Z");
    const [first, second] = bands([...ALL, bad]);
    expect([first!.title, first!.note, first!.tone, first!.rows.length]).toEqual([
      "Live, a check failed",
      null,
      "bad",
      1,
    ]);
    expect(second!.title).toBe("Waits on you");
    expect(testsHeading(bands([...ALL, bad]), true, mSource)).toBe("1 live check failed");
  });

  it("drops what was done over 7 days ago, but nothing that is still asked or still runs", () => {
    const old = "2026-12-22T14:00:00Z";
    expect(
      bands([
        at("ABC-1", test("live"), old),
        at("ABC-2", test("live"), "2026-12-22T14:10:00Z"),
        at("ABC-3", test("accepted", PARKED), old),
        at("ABC-4", test("ready", asks()), old),
        at("ABC-5", test("testing"), old),
      ]).flatMap(({ rows }) => rows.map((shown) => shown.at.test.ticket)),
    ).toEqual(["ABC-4", "ABC-5", "ABC-3", "ABC-2"]);
  });

  it("titles no band that its heading names already", () => {
    const named = (...tests: ReadonlyArray<ReturnType<typeof at>>) => isBandInHeading(bands(tests));
    expect(named(ALL[2]!)).toBe(true);
    expect(named(at("ABC-5", test("liveBad")))).toBe(true);
    // "Nothing waits on you" does not say what these are.
    expect([named(ALL[0]!), named(ALL[1]!), named()]).toEqual([false, false, false]);
    expect(named(ALL[1]!, ALL[2]!)).toBe(false);
  });

  it("is headed by how many wait", () => {
    const heading = (tests: ReadonlyArray<ReturnType<typeof at>>, known = true) =>
      testsHeading(bands(tests), known, mSource);
    expect(heading(ALL)).toBe("1 ticket waits on you");
    expect(heading([ALL[2]!, at("ABC-9", test("ready", asks()))])).toBe("2 tickets wait on you");
    expect(heading([ALL[1]!])).toBe("Nothing waits on you");
    expect(heading([])).toBe("Nothing waits on you");
    // A computer that is away can have more.
    expect(heading([], false)).toBe("Not every computer said what it tests");
    expect(heading(ALL, false)).toBe("1 ticket waits on you");
  });
});

it("tells when the test started", () => {
  const ago = (unit: "now" | "minutes" | "hours" | "days", count: number) =>
    mSource(startedAgo({ unit, count }));
  expect(ago("now", 0)).toBe("started just now");
  expect(ago("minutes", 6)).toBe("started 6 min ago");
  expect(ago("hours", 2)).toBe("started 2 h ago");
  expect(ago("days", 3)).toBe("started 3 d ago");
});

it("knows a refusal that one press takes away from any other", () => {
  const refusal =
    "Mac A may not put this computer's work live yet. Allow it in Settings, Computers.";
  expect(isAboutLiveList(refusal)).toBe(true);
  expect(isAboutLiveList("Mac A is at its live step now.")).toBe(false);
  expect(isAboutLiveList(null)).toBe(false);
});

it("a refused answer says why, a lost one that it can be given again", () => {
  const refused = (cause: Cause.Cause<unknown>) =>
    refusedAnswer(AsyncResult.failure(cause), mSource);
  expect(
    refused(
      Cause.fail(
        new HarnessTestsError({
          reason: "base-changed",
          detail: "main changed the same files. The smoke test runs again first.",
        }),
      ),
    ),
  ).toBe("main changed the same files. The test runs again first.");
  expect(refused(Cause.die(new Error("socket closed")))).toBe(
    "The connection was lost before the reply. Answer again, it counts only once.",
  );
});

describe("a simulator that does not open", () => {
  const device = "5C1B9E3A-0000-4000-8000-000000000017";
  const at = { hostId: DeviceHostId.make("local"), deviceId: DeviceId.make(device) };
  const says = (step: "device" | "app", cause: Cause.Cause<unknown>) =>
    simulatorFailure(
      step,
      { cause },
      { platform: "ios", device, name: "iPhone 17", app: "com.example.shop" },
      mSource,
    );

  it("is named as the owner knows it, and the reason stays", () => {
    expect(says("device", Cause.fail(new DeviceNotFoundError(at)))).toBe(
      "The simulator iPhone 17 is no longer there.",
    );
    expect(
      says(
        "device",
        Cause.fail(
          new DeviceBootError({
            ...at,
            reason: "disk_space",
            diagnostics: `${device}: No space left\n  at spawn`,
            cause: "exit 1",
          }),
        ),
      ),
    ).toBe("iPhone 17 failed to boot: There is not enough free disk space on its device host.");
  });

  it("says that only its app did not start", () => {
    const failed = new DeviceOperationError({
      operation: "launch",
      reason: "command_failed",
      exitCode: 4,
      cause: "exit 4",
    });
    expect(says("device", Cause.fail(failed))).toBe(
      "Device launch failed: The device command failed (exit code 4).",
    );
    expect(says("app", Cause.fail(failed))).toBe("The app did not start. Open it on iPhone 17.");
    expect(says("app", Cause.die(new Error("socket closed")))).toBe("socket closed");
  });
});
