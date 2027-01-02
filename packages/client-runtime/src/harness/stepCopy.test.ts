import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import type { StepsAnswer } from "./nextSteps.ts";
import {
  answerNote,
  isLiveBroken,
  liveRank,
  rowStep,
  stepCopy,
  stepRequest,
  subSessionToOpen,
  waitingHeading,
} from "./stepCopy.ts";

const ANSWERS: ReadonlyArray<StepsAnswer> = ["told", "partial", "reading", "silent", "lost"];

describe("the heading over what waits", () => {
  it("says that nothing waits only when the Mac said so", () => {
    expect(ANSWERS.map((answer) => waitingHeading(0, answer, mSource))).toEqual([
      "Nothing waits on you",
      "Not every ticket could be read",
      "Reading the chats…",
      "No answer about your chats",
      "Connection lost",
    ]);
  });

  it("names the computer whose connection is lost, where there are several", () => {
    expect(waitingHeading(0, "lost", mSource, "Mac A")).toBe("Connection to Mac A lost");
  });

  it("names the computers that are not connected, beside what the others' answer leaves open", () => {
    const note = (answer: StepsAnswer, count: number, ...away: ReadonlyArray<string>) =>
      answerNote(answer, count, away, mSource);
    expect(note("told", 0)).toBeNull();
    // The heading over an empty list says that already.
    expect(note("silent", 0)).toBeNull();
    expect(note("told", 0, "Mac B")).toBe("Mac B is not connected, so more may wait there.");
    expect(note("told", 3, "Mac B", "Mac C")).toBe(
      "Mac B, Mac C are not connected, so more may wait there.",
    );
    expect(note("partial", 1, "Mac B")).toBe(
      "Invoyer did not give some chats' tickets, so more may wait. " +
        "Mac B is not connected, so more may wait there.",
    );
  });
});

it("tells every step in the owner's words, and shortens the question after that", () => {
  const read = (step: HarnessNextStep) => stepCopy(step, mSource);
  expect(
    read({
      kind: "ask",
      ask: "Start the smoke test, or wait?",
      recap: "Smoke NOT RUN.",
      actions: ["Start smoke test"],
      canMerge: false,
    }),
  ).toEqual({
    title: "Start the test, or wait?",
    short: "Start the test",
    detail: "Test NOT RUN.",
  });
  expect(read({ kind: "units", titles: ["Smoke fixes", "Cart"] }).detail).toBe("Test fixes · Cart");
  const plan = { step: 3, of: 8, name: "Write the rules", next: "Open the pull request" };
  expect(read({ kind: "units", titles: ["Cart"], plan }).detail).toBe(
    "Cart · Next: Open the pull request",
  );
  expect(read({ kind: "working", plan, background: "Run the tests" })).toMatchObject({
    title: "Working on step 3 of 8",
    detail: "Write the rules · Next: Open the pull request",
  });
  expect(rowStep({ kind: "working", plan: null, background: "Run the tests" }, mSource)).toBe(
    "Working · Run the tests",
  );
  expect(rowStep({ kind: "working", plan: null, background: null }, mSource)).toBe("Working");
  const waitsFor = (running: boolean): HarnessNextStep => ({
    kind: "none",
    recap: "PR 1 is merged.",
    reportsTo: null,
    waitsFor: { computer: "Mac B", running },
  });
  expect(read(waitsFor(false))).toEqual({
    title: "Waits for Mac B",
    short: "Waits for Mac B",
    detail: "Goes on once it is on.",
  });
  expect(read(waitsFor(true)).title).toBe("Live step on Mac B");
});

it("names the owner's check and the second OK as what they are, not as a question", () => {
  const read = (signoff: "test-ok" | "go-live", minutes?: number) => {
    const { title, short } = stepCopy(
      {
        kind: "request",
        request: "questions",
        questions: 1,
        signoff,
        ...(minutes === undefined ? {} : { minutes }),
      },
      mSource,
    );
    return [title, short];
  };
  expect(read("test-ok", 2)).toEqual(["Your check, about 2 minutes", "Your check"]);
  expect(read("test-ok", 1)).toEqual(["Your check, about 1 minute", "Your check"]);
  expect(read("test-ok")).toEqual(["Your check", "Your check"]);
  expect(read("go-live")).toEqual(["Put it live", "Put it live"]);
});

it("says which sub-session a step of the ticket's chat is about, and how many ask", () => {
  const from = { threadId: "cart", title: "Smoke fixes" };
  const command = (questions: number) =>
    stepCopy({ kind: "request", request: "command", questions, signoff: null, from }, mSource);
  expect(command(1)).toEqual({
    title: "Allow a command",
    short: "Allow a command",
    detail: "Asked by Test fixes",
  });
  expect(command(2)).toMatchObject({ title: "Allow 2 commands", short: "Allow 2 commands" });
  const several = {
    kind: "request",
    request: "command",
    questions: 4,
    signoff: null,
    from,
  } as const;
  expect(stepCopy({ ...several, others: 2 }, mSource)).toMatchObject({
    title: "Allow 4 commands",
    detail: "Asked by Test fixes and 2 more",
  });
  expect(stepCopy({ kind: "stuck", reason: "Press Stop.", from }, mSource)).toMatchObject({
    title: "A sub-session is stuck waiting",
    detail: "Test fixes: Press Stop.",
  });
});

it("leads to a sub-session only for what its ticket's chat can't answer", () => {
  const from = { threadId: "cart", title: "Cart" };
  const request = (kind: Extract<HarnessNextStep, { readonly kind: "request" }>["request"]) =>
    ({ kind: "request", request: kind, questions: 1, signoff: null, from }) as const;
  // Its approval cards and its folder's settings are answered in the ticket's chat.
  expect(subSessionToOpen(request("command"), mSource)).toBeNull();
  expect(subSessionToOpen(request("settings"), mSource)).toBeNull();
  for (const step of [
    request("secret"),
    request("action"),
    request("questions"),
    request("guest"),
    { kind: "stuck", reason: "Press Stop.", from } as const,
  ]) {
    expect(subSessionToOpen(step, mSource)).toEqual({
      threadId: "cart",
      label: "Open the sub-session",
    });
  }
  const { from: _from, ...own } = request("secret");
  expect(subSessionToOpen(own, mSource)).toBeNull();
  expect(subSessionToOpen({ kind: "units", titles: ["Cart"] }, mSource)).toBeNull();
});

describe("a ticket's test in the next step", () => {
  const read = (step: HarnessNextStep) => stepCopy(step, mSource);
  const none = { kind: "none", recap: null, reportsTo: null } as const;
  const stage = { kind: "stage", stageLabel: null, failed: false, note: null } as const;

  it("says what the owner said last, and what runs without them", () => {
    expect(read({ ...none, parked: true })).toEqual({
      title: "Not live yet",
      short: "Not live yet",
      detail: null,
    });
    expect(read({ ...none, waitsForChecks: 42 })).toEqual({
      title: "Waits for checks",
      short: "Waits for checks",
      detail: null,
    });
    expect(read({ ...stage, stage: 11, look: { what: "The page." } })).toEqual({
      title: "Look at the live version",
      short: "Your look",
      detail: "The page.",
    });
    expect(read({ ...stage, stage: 8, test: "notRight" }).title).toBe(
      "Go on with what is not right",
    );
    const broken = { ...stage, stage: 11, test: "liveBad" } as const;
    expect(read(broken)).toMatchObject({
      title: "The live check failed",
      short: "The live check failed",
      detail: null,
    });
    expect(read({ ...broken, note: "The basket shows no price." }).detail).toBe(
      "The basket shows no price.",
    );
  });

  it("says why nothing went live, and what the chat does about it", () => {
    const why = "Its checks failed. The chat asks again.";
    const plan = { step: 2, of: 5, name: "Run the tests" };
    expect(read({ kind: "working", plan, why })).toMatchObject({
      title: "Working on step 2 of 5",
      detail: why,
    });
    expect(read({ ...stage, stage: 8, why }).detail).toBe(why);
    expect(read({ ...stage, stage: 11, test: "liveBad", why: "No price." }).detail).toBe(
      "No price.",
    );
    const taken: HarnessNextStep = { ...none, commandsWait: true };
    expect(read(taken)).toMatchObject({ title: "Merged, the commands wait", detail: null });
    expect(stepRequest(taken, mSource)?.label).toBe("Put it live");
    const waitsFor = { computer: "Mac B", running: false };
    expect(read({ ...none, waitsFor: { ...waitsFor, on: true } }).detail).toBeNull();
    expect(read({ ...none, waitsFor }).detail).toBe("Goes on once it is on.");
  });

  it("says first that the live step stopped, and has the chat ask with the command in it", () => {
    const liveStopped = { computer: "Mac B", command: "ssh app 'rm -r old'" };
    const stopped: HarnessNextStep = { ...stage, stage: 11, liveStopped };
    expect(read(stopped)).toEqual({
      title: "Stopped: a command you didn't allow",
      short: "Stopped on the way live",
      detail: "On Mac B",
    });
    expect(isLiveBroken(stopped)).toBe(true);
    expect(liveRank(stopped)).toBeLessThan(
      liveRank({ ...stage, stage: 11, liveBroken: { why: null } }),
    );
    expect(stepRequest(stopped, mSource)?.label).toBe("Ask me again");
    // Whatever its chat does, unless that is the question itself.
    const working: HarnessNextStep = { kind: "working", plan: null, liveStopped };
    expect(read(working).detail).toBe("On Mac B · Working");
    const asks = { kind: "request", request: "questions", questions: 1, liveStopped } as const;
    const label = (step: HarnessNextStep) => stepRequest(step, mSource)?.label ?? null;
    expect(label(working)).toBe("Ask me again");
    expect(label({ ...asks, signoff: null })).toBe("Ask me again");
    expect(label({ ...asks, signoff: "go-live" })).toBeNull();
    const waitsFor = { computer: "Mac B", running: false, commands: true as const };
    expect(read({ ...none, waitsFor })).toMatchObject({
      title: "Merged, the commands wait",
      detail: "Waits for Mac B",
    });
  });

  it("has the chat do what the button says, and offers it only where it can", () => {
    const blocked = (reason: "checks" | "conflicts" | "buildsOn"): HarnessNextStep => ({
      kind: "mergeBlocked",
      pullRequest: 2,
      reason,
      on: reason === "buildsOn" ? 1 : null,
    });
    const labels = (step: HarnessNextStep) => stepRequest(step, mSource)?.label ?? null;
    expect(labels({ ...none, parked: true })).toBe("Put it live");
    expect(labels(blocked("checks"))).toBe("Fix it");
    expect(labels(blocked("conflicts"))).toBe("Fix it");
    expect(labels(blocked("buildsOn"))).toBeNull();
    expect(labels({ kind: "unblock", reason: "2 parked questions" })).toBe("Ask me");
    expect(labels({ kind: "unblock", reason: "No access to the server" })).toBeNull();
    expect(labels(none)).toBeNull();
    // The words for the agent are no answer to a question about a test.
    const texts = [{ ...none, parked: true } as const, blocked("checks")].map(
      (step) => stepRequest(step, mSource)!.asks,
    );
    expect(texts).toEqual([
      "I want it live now. Ask me your question about going live.",
      "The checks of pull request 2 failed. Find out why, repair it and go on.",
    ]);
  });
});

it("a broken live version comes first, then what its chat asks or does", () => {
  const broken = { liveBroken: { why: "The basket shows no price." } };
  const read = (step: HarnessNextStep) => stepCopy(step, mSource);
  const title = "The live check failed";
  expect(
    read({ kind: "ask", ask: "Roll it back?", recap: "", actions: [], canMerge: false, ...broken }),
  ).toMatchObject({ title, short: title, detail: "The basket shows no price. · Roll it back?" });
  expect(read({ kind: "unblock", reason: "No access.", liveBroken: { why: null } })).toMatchObject({
    title,
    detail: "Unblock this ticket · No access.",
  });
  // At rest there is nothing to add but the reason.
  expect(read({ kind: "none", recap: null, reportsTo: null, ...broken }).detail).toBe(
    "The basket shows no price.",
  );
  // It says so itself already.
  const stage = { kind: "stage", stage: 11, stageLabel: "Shipped", failed: false } as const;
  const why = "The basket shows no price.";
  expect(read({ ...stage, note: null, test: "liveBad", why, ...broken })).toMatchObject({
    title,
    detail: why,
  });
});

it("a merged ticket goes on with shipping, also while its stage still says test", () => {
  const stage = { kind: "stage", stage: 8, stageLabel: "In testing", failed: false } as const;
  const why = "It is merged.";
  const read = (step: HarnessNextStep) => stepCopy(step, mSource);
  expect(read({ ...stage, note: null }).title).toBe("Continue the test");
  expect(read({ ...stage, note: null, merged: true, why })).toMatchObject({
    title: "Continue shipping",
    detail: why,
  });
});
