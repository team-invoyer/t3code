import { assert, describe, it } from "@effect/vitest";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { ACCOUNTS_DRY_TOPIC, CLAUDE_UNREACHABLE_TOPIC } from "@t3tools/contracts/harnessWaiting";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type { OwnerNotice } from "../waiting/OwnerNotices.ts";
import { PUSH_OFF_TOPIC } from "./HarnessPush.ts";
import { isNews, noticeAsks, openNotice, type Wait, waitOf } from "./waits.ts";

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 29, 9, minute));
const iso = (minute: number) => DateTime.formatIso(at(minute));

const chat = (step: HarnessNextStep, asideUntil: string | null = null): HarnessChatStep => ({
  threadId: "coord",
  since: iso(10),
  asideUntil,
  step,
});
const notice = (id: string, minute = 5, threadId: string | null = "coord"): OwnerNotice => ({
  id,
  title: "JKLM-1: secret client words",
  body: "More of them.",
  threadId,
  since: iso(minute),
});

type StepOf<K extends HarnessNextStep["kind"]> = Extract<HarnessNextStep, { readonly kind: K }>;
const request = (
  kind: StepOf<"request">["request"],
  questions = 0,
  signoff: StepOf<"request">["signoff"] = null,
): HarnessNextStep => ({ kind: "request", request: kind, questions, signoff });
const stage = (number: number, failed = false): HarnessNextStep => ({
  kind: "stage",
  stage: number,
  stageLabel: null,
  failed,
  note: null,
});
const blocked = {
  kind: "mergeBlocked",
  pullRequest: 12,
  reason: "checks",
  on: null,
} satisfies HarnessNextStep;
const ask = {
  kind: "ask",
  ask: "Ship the client's thing?",
  recap: "",
  actions: [],
  canMerge: false,
} satisfies HarnessNextStep;

const STOPPED = { liveStopped: { computer: "Mac B", command: "a client's command", at: iso(8) } };

describe("waitOf", () => {
  it.each<readonly [HarnessNextStep, string, boolean]>([
    [request("questions", 1), "Has a question for you", true],
    [request("questions", 2), "Has 2 questions for you", true],
    [request("questions", 2, "smoke-pass"), "Waits for your sign-off", true],
    [request("questions", 1, "test-ok"), "Is ready for your check", true],
    [request("questions", 1, "go-live"), "Waits for your OK to go live", true],
    [request("command", 1), "Asks to run a command", true],
    [request("secret", 1), "Needs a secret from you", true],
    [request("settings"), "Its folder's settings need your OK", false],
    [request("action"), "Needs something only you can do", true],
    [request("guest"), "A guest message waits", true],
    [{ kind: "stuck", reason: "Press Stop." }, "Is stuck and can't go on by itself", true],
    [ask, "Waits for your answer", false],
    [
      { ...stage(11), look: { what: "A client's page" } } as HarnessNextStep,
      "Waits for your look at the live version",
      false,
    ],
    [
      { kind: "merge", pullRequest: 12, stage: 9, files: 1, lines: 2 },
      "Pull request 12 is ready to merge",
      false,
    ],
    [blocked, "Pull request 12 can't be merged yet", false],
    [{ kind: "unblock", reason: "A client's words" }, "Is blocked", false],
    [stage(7), "Ready for testing", false],
    [stage(8), "Stopped and waits for you", false],
    [stage(7, true), "Its last turn failed", false],
    [{ ...stage(10), ...STOPPED }, "Stopped on the way live", true],
    [{ ...request("questions", 1, "go-live"), ...STOPPED }, "Stopped on the way live", true],
  ])("%o reads as a fixed sentence", (step, body, asks) => {
    const { test, ...wait } = waitOf(chat(step), undefined)!;
    assert.deepStrictEqual(wait, { since: iso(10), body, asks });
    assert.strictEqual(
      test,
      step.kind === "request" && /^(?:test-ok|go-live)$/u.test(step.signoff ?? ""),
    );
    // The chat's own step says more than an agent's notice, and Later silences both.
    const told = notice("push:coord");
    assert.strictEqual(waitOf(chat(step), told)?.body, body);
    assert.isNull(waitOf(chat(step, iso(59)), told));
  });

  it.each<HarnessNextStep>([
    { kind: "held", reason: "limit" },
    { kind: "held", reason: "unreachable" },
    { kind: "working", plan: null },
    { kind: "units", titles: ["Unit"] },
    { kind: "done" },
    { kind: "unread", ticket: "JKLM-1", failed: true },
    { kind: "none", recap: null, reportsTo: null },
  ])("%o is no wait, unless its agent told the owner something", (step) => {
    assert.isNull(waitOf(chat(step), undefined));
    assert.deepStrictEqual(waitOf(chat(step), notice("push:coord")), {
      since: iso(5),
      body: "Needs you",
      asks: false,
      test: false,
    });
    assert.isNull(waitOf(chat(step, iso(59)), notice("push:coord")));
  });

  it.each<HarnessNextStep>([
    { kind: "held", reason: "limit" },
    { kind: "working", plan: null },
    { kind: "units", titles: ["Unit"] },
    { kind: "none", recap: null, reportsTo: null },
  ])("a live step that stopped waits since then, also while its chat is %o", (step) => {
    const stopped = { ...step, ...STOPPED };
    for (const told of [undefined, notice("push:coord")]) {
      assert.deepStrictEqual(waitOf(chat(stopped), told), {
        since: iso(8),
        body: "Stopped on the way live",
        asks: true,
        test: false,
      });
    }
    assert.isNull(waitOf(chat(stopped, iso(59)), undefined), "put aside");
  });

  it("a chat that is not open waits for nothing", () => {
    assert.isNull(waitOf(undefined, notice("push:coord")));
  });
});

describe("noticeAsks", () => {
  it("only what a chat needs from the owner, not what Resolver tells about itself", () => {
    const asks = (id: string, threadId?: string | null) =>
      noticeAsks(notice(id, 5, threadId === undefined ? "coord" : threadId));
    for (const id of ["thread coord: the logo", "push:coord", "parked:JKLM-1", "cut_stuck:coord"]) {
      assert.isTrue(asks(id), id);
      assert.isFalse(asks(id, null), id);
    }
    for (const id of [
      `${ACCOUNTS_DRY_TOPIC}coord`,
      CLAUDE_UNREACHABLE_TOPIC,
      "rollover_held:coord",
      "scheduled:task-1",
    ]) {
      assert.isFalse(asks(id), id);
    }
    assert.isFalse(asks(PUSH_OFF_TOPIC, null));
  });
});

const shell = (rest: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    latestRunRequestedAt: at(1),
    latestRunStartedAt: at(1),
    latestUserAuthoredMessageAt: at(1),
    lastVisitedAt: null,
    ...rest,
  }) as OrchestrationV2ThreadShell;

describe("openNotice", () => {
  it("the newest one the owner has not answered", () => {
    const notices = [notice("thread coord: a", 5), notice("push:coord", 7)];
    const open = (rest?: Partial<OrchestrationV2ThreadShell>) =>
      openNotice(notices, new Map([["coord", shell(rest)]]))?.id;
    assert.strictEqual(open(), "push:coord");
    assert.isUndefined(open({ latestUserAuthoredMessageAt: at(8) }));
    assert.isUndefined(open({ latestRunRequestedAt: at(8) }));
  });

  it("parked questions stay open through the coordinator's own turns", () => {
    const parked = [notice("parked:JKLM-1")];
    const later = shell({ latestRunRequestedAt: at(8) });
    assert.strictEqual(openNotice(parked, new Map([["coord", later]]))?.id, "parked:JKLM-1");
  });
});

describe("isNews", () => {
  const wait = (minute: number, asks = false): Wait => ({
    since: iso(minute),
    body: "",
    asks,
    test: false,
  });
  const told = (minute: number, asks = false) => ({ since: iso(minute), asks });

  it("a chat alerts again only once the owner was in it, or when it asks for the first time", () => {
    assert.isTrue(isNews(wait(10), undefined, shell()));
    const seen = shell({ lastVisitedAt: at(12) });
    assert.isFalse(isNews(wait(10), told(10), seen));
    assert.isFalse(isNews(wait(9), told(10), seen));

    assert.isTrue(isNews(wait(20), told(10), seen));
    assert.isTrue(isNews(wait(20), told(10), shell({ lastVisitedAt: at(10) })));
    assert.isTrue(isNews(wait(20), told(10), shell({ latestUserAuthoredMessageAt: at(12) })));
    // A client may date its visit by the chat's last change, which is older than a notice.
    const opened = shell({
      lastVisitedAt: at(5),
      opens: { openedAt: Date.UTC(2026, 11, 29, 9, 12) } as never,
    });
    assert.isTrue(isNews(wait(20), told(10), opened));

    const untouched = shell({ lastVisitedAt: at(9) });
    assert.isFalse(isNews(wait(20), told(10), untouched));
    assert.isTrue(isNews(wait(20, true), told(10), untouched));
    assert.isFalse(isNews(wait(20, true), told(10, true), untouched));
    // A guest writes in a chat that had stopped: the wait keeps the date of the chat's last turn.
    assert.isTrue(isNews(wait(10, true), told(10), untouched));
  });
});
