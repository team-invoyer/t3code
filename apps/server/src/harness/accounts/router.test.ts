import { assert, describe, it } from "@effect/vitest";
import { ALWAYS_RESERVED_TICKET_PREFIXES } from "@t3tools/contracts/harnessAccounts";

import {
  applyRateLimit,
  applyUsageSnapshot,
  availableAt,
  currentMeter,
  DRY_MARK_SECONDS,
  earliestReset,
  EMPTY_METER,
  headroom,
  SIGN_IN_RETRY_SECONDS,
  standing,
  switchAtOf,
  type AccountStatus,
  type Meter,
} from "./meter.ts";
import {
  canRelocate,
  choose,
  chromeAnswer,
  isConfirmed,
  pick,
  planTurnEnd,
  stay,
  switchTarget,
  type Account,
  type Candidate,
} from "./router.ts";

const NOW = 1_000;
const LATER = 5_000;

const meter = (five: number | null, seven: number | null, status: AccountStatus): Meter => ({
  fiveHour: five === null ? null : { utilization: five, resetsAt: LATER },
  sevenDay: seven === null ? null : { utilization: seven, resetsAt: LATER },
  status,
  updatedAt: NOW,
});

const candidate = (
  id: string,
  five: number | null,
  seven: number | null,
  status: AccountStatus,
): Candidate => {
  const m = meter(five, seven, status);
  return { id, standing: standing(m, NOW, 0.98), headroom: headroom(m, NOW), running: 0 };
};

const account = (
  id: string,
  m: Meter,
  extra: Partial<Pick<Account, "kind" | "reservedFor" | "identity">> = {},
): Account => ({
  id,
  label: id,
  kind: extra.kind ?? "token",
  reservedFor: extra.reservedFor ?? null,
  identity: extra.identity ?? null,
  meter: m,
});

const NO_NEEDS = { ticketCode: "JKLM-1", chrome: false };
const NONE = new Map<string, number>();

describe("ported from router.rs", () => {
  it("headroom is what is left in the fuller window", () => {
    assert.strictEqual(
      pick([candidate("1", 0.5, 0.2, "usable"), candidate("2", 0.1, 0.6, "usable")]),
      "1",
    );
    assert.strictEqual(
      pick([candidate("1", 0.5, null, "usable"), candidate("2", 0.1, 0.6, "usable")]),
      "1",
    );
  });

  it("an account with nothing measured has all its room", () => {
    assert.strictEqual(
      pick([candidate("1", 0.5, null, "usable"), candidate("2", null, null, "usable")]),
      "2",
    );
  });

  it("an expired window counts as empty", () => {
    const stale: Meter = {
      fiveHour: { utilization: 0.99, resetsAt: NOW - 1 },
      sevenDay: { utilization: 0.3, resetsAt: LATER },
      status: "dry",
      updatedAt: 0,
    };
    assert.strictEqual(standing(stale, NOW, 0.98), "usable");
    assert.closeTo(headroom(stale, NOW), 0.7, 1e-9);
  });

  it("a tie goes to the fewest running sessions, then the oldest", () => {
    const busy = { ...candidate("1", 0.5, null, "usable"), running: 2 };
    assert.strictEqual(
      pick([busy, { ...busy, id: "3", running: 1 }, { ...busy, id: "2", running: 1 }]),
      "2",
    );
  });

  it("dry and signed-out accounts are skipped", () => {
    const dry = candidate("1", 1, 0.2, "dry");
    const signedOut = candidate("2", null, null, "needsSignIn");
    const low = candidate("3", 0.99, null, "low");
    assert.strictEqual(pick([dry, signedOut]), null);
    assert.strictEqual(pick([dry, signedOut, low]), "3");
  });

  it("dry with nothing measured is not room", () => {
    assert.strictEqual(candidate("1", null, null, "dry").standing, "out");
    assert.strictEqual(candidate("1", null, null, "dry").headroom, 0);
  });

  it("a warning below the threshold is strained and a full window is out", () => {
    assert.strictEqual(candidate("1", 0.75, null, "low").standing, "strained");
    assert.strictEqual(candidate("1", 0.985, null, "usable").standing, "strained");
    assert.strictEqual(candidate("1", 1, null, "usable").standing, "out");
    assert.strictEqual(candidate("1", 0.97, null, "usable").standing, "usable");
  });

  it("the threshold is a setting", () => {
    const m = meter(0.6, null, "usable");
    assert.strictEqual(standing(m, NOW, 0.98), "usable");
    assert.strictEqual(standing(m, NOW, 0.5), "strained");
  });

  it("a session moves only to an account with more room that is not in trouble", () => {
    const strained = candidate("1", 0.99, null, "low");
    const roomy = candidate("2", 0.2, null, "usable");
    const tight = candidate("3", 0.995, null, "low");
    assert.strictEqual(switchTarget(strained, [roomy, tight]), "2");
    assert.strictEqual(switchTarget(strained, [tight]), null);
    assert.strictEqual(switchTarget(roomy, [strained]), null, "an account that is fine stays");
  });

  it("a session on a dry account takes even a strained one", () => {
    assert.strictEqual(
      switchTarget(candidate("1", 1, null, "dry"), [candidate("2", 0.75, null, "low")]),
      "2",
    );
  });

  it("two strained accounts do not trade a session back and forth", () => {
    const a = candidate("1", 0.99, null, "low");
    const b = candidate("2", 0.985, null, "low");
    assert.strictEqual(switchTarget(a, [b]), null);
    assert.strictEqual(switchTarget(b, [a]), null);
  });

  it("waiting ends when the full windows reset", () => {
    const bothFull: Meter = {
      fiveHour: { utilization: 1, resetsAt: 2_000 },
      sevenDay: { utilization: 1, resetsAt: 9_000 },
      status: "dry",
      updatedAt: NOW,
    };
    const fiveFull = meter(1, 0.3, "dry");
    const signedOut = meter(null, null, "needsSignIn");
    assert.strictEqual(availableAt(bothFull, NOW), 9_000);
    assert.strictEqual(availableAt(fiveFull, NOW), LATER);
    // A failed sign-in is tried again after a pause, so a wait never hangs on it forever.
    assert.strictEqual(availableAt(signedOut, NOW), NOW + SIGN_IN_RETRY_SECONDS);
    assert.strictEqual(
      earliestReset([bothFull, fiveFull, signedOut], NOW),
      NOW + SIGN_IN_RETRY_SECONDS,
    );
    assert.strictEqual(availableAt({ ...signedOut, updatedAt: null }, NOW), null);
  });

  it("a session is moved only when nothing is in flight", () => {
    const idle = { idle: true, openPrompts: false, backgroundWork: false, busy: false };
    assert.isTrue(canRelocate(idle));
    assert.isFalse(canRelocate({ ...idle, idle: false }));
    assert.isFalse(canRelocate({ ...idle, openPrompts: true }));
    assert.isFalse(canRelocate({ ...idle, backgroundWork: true }));
    assert.isFalse(canRelocate({ ...idle, busy: true }));
  });
});

describe("meter updates", () => {
  it("a rate-limit event sets its window and the status follows the fill", () => {
    const low = applyRateLimit(
      EMPTY_METER,
      { status: "allowed", rateLimitType: "five_hour", utilization: 0.985, resetsAt: LATER },
      NOW,
    );
    assert.deepStrictEqual(low.fiveHour, { utilization: 0.985, resetsAt: LATER });
    assert.strictEqual(low.status, "low");
    const refused = applyRateLimit(low, { status: "rejected", rateLimitType: "seven_day" }, NOW);
    assert.strictEqual(refused.status, "dry");
    assert.deepStrictEqual(refused.fiveHour, low.fiveHour, "an event without a window keeps it");
    const warned = applyRateLimit(EMPTY_METER, { status: "allowed_warning" }, NOW);
    assert.strictEqual(warned.status, "low");
  });

  it("a needs-sign-in mark clears once the account answers again, and holds until then", () => {
    const signedOut = { ...EMPTY_METER, status: "needsSignIn" as const, updatedAt: NOW };
    assert.strictEqual(applyRateLimit(signedOut, { status: "allowed" }, NOW).status, "usable");
    assert.strictEqual(
      applyRateLimit(signedOut, { status: "rejected" }, NOW).status,
      "needsSignIn",
    );
    assert.strictEqual(standing(signedOut, NOW + 60, 0.98), "out");
    // After the pause one session may try it again; a new failure marks it once more.
    assert.strictEqual(standing(signedOut, NOW + SIGN_IN_RETRY_SECONDS, 0.98), "usable");
  });

  it("paid overage is not a refusal: the account is not marked dry", () => {
    const overage = applyRateLimit(
      EMPTY_METER,
      {
        status: "rejected",
        overageStatus: "allowed",
        rateLimitType: "five_hour",
        utilization: 1,
        resetsAt: LATER,
      },
      NOW,
    );
    assert.notStrictEqual(overage.status, "dry");
    assert.strictEqual(
      applyRateLimit(EMPTY_METER, { status: "rejected", rateLimitType: "five_hour" }, NOW).status,
      "dry",
    );
  });

  // Seen in the installed app: the week had reset, and every event marked the account "low" again.
  it("a window that has reset does not count for the status of a later event", () => {
    const five = { utilization: 0.1, resetsAt: LATER };
    const allowed = { status: "allowed", rateLimitType: "five_hour", ...five } as const;
    for (const utilization of [0.99, 1]) {
      const before: Meter = {
        ...EMPTY_METER,
        sevenDay: { utilization, resetsAt: NOW - 1 },
        status: "low",
        updatedAt: NOW - 1,
      };
      const next = applyRateLimit(before, allowed, NOW);
      assert.strictEqual(next.status, "usable");
      assert.deepStrictEqual(next.fiveHour, five);
      assert.strictEqual(standing(next, NOW, 0.98), "usable");
      const snapshot = applyUsageSnapshot(before, {}, NOW);
      assert.strictEqual(snapshot.status, "usable");
      // One that still runs counts, as before.
      const live = { ...before, sevenDay: { utilization, resetsAt: LATER } };
      const status = utilization === 1 ? "dry" : "low";
      assert.strictEqual(applyRateLimit(live, allowed, NOW).status, status);
      assert.strictEqual(applyUsageSnapshot(live, {}, NOW).status, status);
      // The event's own warning is a mark without any window, and lasts until the next event.
      const warned = applyRateLimit(before, { ...allowed, status: "allowed_warning" }, NOW);
      assert.strictEqual(warned.status, "low");
      assert.strictEqual(currentMeter(warned, NOW + 60).status, "low");
      assert.strictEqual(standing(warned, NOW + 60, 0.98), "strained");
    }
  });

  it("a mark that only a reset window explains is gone at once, also from stored data", () => {
    const reset = { utilization: 0.99, resetsAt: NOW - 100 };
    const low: Meter = { fiveHour: null, sevenDay: reset, status: "low", updatedAt: NOW };
    // Stored by an older version, after the reset; and marked rightly, before it.
    for (const stored of [low, { ...low, updatedAt: NOW - 200 }]) {
      for (const fiveHour of [null, { utilization: 0.4, resetsAt: LATER }]) {
        const now = currentMeter({ ...stored, fiveHour }, NOW);
        assert.strictEqual(now.status, "usable");
        assert.deepStrictEqual(now.sevenDay, { ...reset, utilization: 0 });
        assert.deepStrictEqual(now.fiveHour, fiveHour);
        assert.strictEqual(standing({ ...stored, fiveHour }, NOW, 0.98), "usable");
      }
      // Another window that is nearly full still explains it.
      const full = { ...stored, fiveHour: { utilization: 0.99, resetsAt: LATER } };
      assert.strictEqual(currentMeter(full, NOW).status, "low");
      assert.strictEqual(standing(full, NOW, 0.98), "strained");
    }
    // A warning at 80% belongs to the window it was given in, not to the next one.
    const warned = { ...low, sevenDay: { ...reset, utilization: 0.8 }, updatedAt: NOW - 200 };
    assert.strictEqual(currentMeter(warned, NOW - 101).status, "low");
    assert.strictEqual(currentMeter(warned, NOW).status, "usable");
    // A cut turn marks an account dry without saying which window: that mark stays.
    const cut: Meter = { ...low, sevenDay: { ...reset, utilization: 1 }, status: "dry" };
    assert.strictEqual(currentMeter(cut, NOW).status, "dry");
    assert.strictEqual(currentMeter(cut, NOW + DRY_MARK_SECONDS).status, "usable");
    assert.strictEqual(currentMeter({ ...cut, status: "needsSignIn" }, NOW).status, "needsSignIn");
  });

  it("a dry mark made after a window reset still holds; one made before it does not", () => {
    const expired = { utilization: 1, resetsAt: NOW - 10 };
    const markedAfter: Meter = { fiveHour: expired, sevenDay: null, status: "dry", updatedAt: NOW };
    const markedBefore: Meter = { ...markedAfter, updatedAt: NOW - 20 };
    assert.strictEqual(standing(markedAfter, NOW, 0.98), "out");
    assert.strictEqual(standing(markedBefore, NOW, 0.98), "usable");
  });

  it("a dry mark with no live window lapses 15 minutes after it was made", () => {
    const cut: Meter = { ...EMPTY_METER, status: "dry", updatedAt: NOW };
    assert.strictEqual(DRY_MARK_SECONDS, 15 * 60);
    assert.strictEqual(standing(cut, NOW + 14 * 60, 0.98), "out");
    assert.strictEqual(headroom(cut, NOW + 14 * 60), 0);
    assert.strictEqual(availableAt(cut, NOW), NOW + DRY_MARK_SECONDS);
    assert.strictEqual(standing(cut, NOW + 16 * 60, 0.98), "usable");
    assert.strictEqual(headroom(cut, NOW + 16 * 60), 1);
    // A reset window is no live window either; a live one still decides.
    const afterReset: Meter = { ...cut, fiveHour: { utilization: 1, resetsAt: NOW - 10 } };
    assert.strictEqual(standing(afterReset, NOW + 16 * 60, 0.98), "usable");
    const live: Meter = { ...cut, fiveHour: { utilization: 0.4, resetsAt: LATER } };
    assert.strictEqual(standing(live, NOW + 16 * 60, 0.98), "out");
  });

  it("IC_SWITCH_AT overrides the 98% switch point when it is a fraction", () => {
    assert.strictEqual(switchAtOf(undefined), 0.98);
    assert.strictEqual(switchAtOf("0.9"), 0.9);
    assert.strictEqual(switchAtOf("90"), 0.98);
    assert.strictEqual(switchAtOf("x"), 0.98);
    assert.strictEqual(switchAtOf(""), 0.98);
  });

  it("a usage snapshot reads percent and ISO resets", () => {
    const resets = "1970-01-01T01:23:20.000Z";
    const next = applyUsageSnapshot(
      EMPTY_METER,
      { five_hour: { utilization: 99, resets_at: resets }, seven_day: null },
      NOW,
    );
    assert.deepStrictEqual(next.fiveHour, { utilization: 0.99, resetsAt: LATER });
    assert.strictEqual(next.status, "low");
  });

  // Claude can refuse for a limit that its two windows do not show.
  it("a usage snapshot with room leaves a fresh dry mark and its end alone", () => {
    const roomy = {
      five_hour: { utilization: 40, resets_at: "1970-01-01T01:23:20.000Z" },
      seven_day: { utilization: 30, resets_at: "1970-01-01T01:23:20.000Z" },
    };
    const cut: Meter = { ...EMPTY_METER, status: "dry", updatedAt: NOW };
    const end = NOW + DRY_MARK_SECONDS;
    assert.deepStrictEqual(applyUsageSnapshot(cut, roomy, end - 1), cut);
    // Later the measured room counts again, as the mark would have ended by itself.
    assert.strictEqual(applyUsageSnapshot(cut, roomy, end).status, "usable");
    const refused: Meter = { ...cut, fiveHour: { utilization: 0.9, resetsAt: LATER } };
    assert.deepStrictEqual(applyUsageSnapshot(refused, {}, end), refused);
    assert.strictEqual(applyUsageSnapshot(refused, roomy, end).status, "usable");
    const full = { five_hour: { utilization: 100, resets_at: "1970-01-01T01:23:20.000Z" } };
    assert.strictEqual(applyUsageSnapshot(cut, full, NOW + 1).status, "dry");
  });

  it("a usage snapshot does not prolong a failed sign-in", () => {
    const out: Meter = { ...EMPTY_METER, status: "needsSignIn", updatedAt: NOW };
    const next = applyUsageSnapshot(out, {}, NOW + 200);
    assert.deepInclude(next, { status: "needsSignIn", updatedAt: NOW });
  });

  it("a window nobody used yet reads as empty, not as the last one", () => {
    const old: Meter = { ...EMPTY_METER, fiveHour: { utilization: 0.7, resetsAt: LATER } };
    const unused = { five_hour: { utilization: 0, resets_at: null } };
    assert.deepStrictEqual(applyUsageSnapshot(old, unused, NOW).fiveHour, {
      utilization: 0,
      resetsAt: NOW,
    });
  });
});

describe("account choice", () => {
  const main = account("main", meter(0.1, null, "usable"), { kind: "signedIn" });
  const second = account("second", meter(0.05, null, "usable"));
  const def = account("def", meter(0, null, "usable"), { reservedFor: "DEF" });

  it("picks the account with most headroom", () => {
    assert.deepStrictEqual(choose([main, second], NO_NEEDS, NONE, NOW), {
      _tag: "Account",
      id: "second",
    });
  });

  it("chrome sessions stay on the signed-in account", () => {
    assert.deepStrictEqual(choose([main, second], { ...NO_NEEDS, chrome: true }, NONE, NOW), {
      _tag: "Account",
      id: "main",
    });
    const dryMain = { ...main, meter: meter(1, null, "dry") };
    assert.strictEqual(
      choose([dryMain, second], { ...NO_NEEDS, chrome: true }, NONE, NOW)._tag,
      "Wait",
      "a dry main account makes a chrome session wait, never move to a token",
    );
  });

  it("DEF tickets run only on the DEF account and nothing else runs there", () => {
    assert.deepStrictEqual(
      choose([main, second, def], { ticketCode: " def-42 ", chrome: false }, NONE, NOW),
      { _tag: "Account", id: "def" },
    );
    assert.deepStrictEqual(choose([main, def], NO_NEEDS, NONE, NOW), {
      _tag: "Account",
      id: "main",
    });
    const dryBrc = { ...def, meter: meter(1, null, "dry") };
    assert.deepStrictEqual(
      choose([main, second, dryBrc], { ticketCode: "DEF-42", chrome: false }, NONE, NOW),
      { _tag: "Wait", until: LATER },
    );
  });

  it("a ticket of a prefix kept apart is refused without an account for it, not run elsewhere", () => {
    assert.strictEqual(
      choose(
        [main, second],
        { ticketCode: `${ALWAYS_RESERVED_TICKET_PREFIXES[0]}-42`, chrome: false },
        NONE,
        NOW,
      )._tag,
      "NoEligibleAccount",
    );
  });

  it("waits when every account is dry", () => {
    const dry = (id: string) => account(id, meter(1, null, "dry"));
    assert.deepStrictEqual(choose([dry("a"), dry("b")], NO_NEEDS, NONE, NOW), {
      _tag: "Wait",
      until: LATER,
    });
  });
});

describe("turn end", () => {
  const strained = account("a", meter(0.985, null, "low"));
  const roomy = account("b", meter(0.2, null, "usable"));
  const base = {
    accounts: [strained, roomy],
    current: "a",
    needs: NO_NEEDS,
    pinned: false,
    limitHit: false,
    fill: null,
    running: NONE,
    now: NOW,
  };

  it("moves at 98% to the roomier account, without a continuation", () => {
    assert.deepStrictEqual(planTurnEnd(base).relocation, {
      _tag: "Move",
      to: "b",
      reason: "accountLow",
      continuation: false,
    });
    assert.isNull(
      planTurnEnd({ ...base, accounts: [account("a", meter(0.97, null, "usable")), roomy] })
        .relocation,
    );
  });

  it("98% is the default threshold, before any warning status", () => {
    const filling = account("a", meter(0.985, null, "usable"));
    assert.strictEqual(
      planTurnEnd({ ...base, accounts: [filling, roomy] }).relocation?._tag,
      "Move",
    );
  });

  it("continues on another account after a limit hit mid-turn", () => {
    assert.deepStrictEqual(planTurnEnd({ ...base, limitHit: true }).relocation, {
      _tag: "Move",
      to: "b",
      reason: "limitRefused",
      continuation: true,
    });
  });

  it("a limit hit with nowhere to go waits for the earliest reset", () => {
    assert.deepStrictEqual(
      planTurnEnd({ ...base, accounts: [strained], limitHit: true }).relocation,
      { _tag: "Wait", until: LATER },
    );
  });

  it("rolls over to a fresh session at 80% context", () => {
    assert.strictEqual(planTurnEnd({ ...base, fill: 0.8 }).rollover, 0.8);
    assert.isNull(planTurnEnd({ ...base, fill: 0.79 }).rollover);
  });

  it("a pin holds at 98% but a limit hit moves the session anyway", () => {
    assert.isNull(planTurnEnd({ ...base, pinned: true }).relocation);
    assert.deepStrictEqual(planTurnEnd({ ...base, pinned: true, limitHit: true }).relocation, {
      _tag: "Move",
      to: "b",
      reason: "limitRefused",
      continuation: true,
    });
  });

  it("a move never breaks the Chrome or DEF rules", () => {
    const main = account("main", meter(0.985, null, "low"), { kind: "signedIn" });
    assert.isNull(
      planTurnEnd({
        ...base,
        accounts: [main, roomy],
        current: "main",
        needs: { ...NO_NEEDS, chrome: true },
      }).relocation,
    );
    const def = account("def", meter(0.985, null, "low"), { reservedFor: "DEF" });
    assert.isNull(
      planTurnEnd({
        ...base,
        accounts: [def, roomy],
        current: "def",
        needs: { ticketCode: "DEF-1", chrome: false },
      }).relocation,
    );
    assert.isNull(
      planTurnEnd({
        ...base,
        accounts: [strained, account("def", meter(0, null, "usable"), { reservedFor: "DEF" })],
      }).relocation,
      "a non-DEF ticket never moves onto the DEF account",
    );
  });
});

describe("Chrome signed into the DEF account", () => {
  const brcIdentity = { email: "dev@def.example", organizationId: "org-def" };
  const brcToken = account("def", meter(0, null, "usable"), {
    reservedFor: "DEF",
    identity: brcIdentity,
  });
  const spare = account("spare", meter(0, null, "usable"));
  const signedIn = (identity: { email: string | null; organizationId: string | null } | null) =>
    account("main", meter(0.5, null, "usable"), { kind: "signedIn", identity });

  it("a DEF main session runs on the signed-in login when it is the DEF account", () => {
    const main = signedIn({ email: "DEV@def.example", organizationId: null });
    assert.deepStrictEqual(
      choose([main, spare, brcToken], { ticketCode: "DEF-9", chrome: true }, NONE, NOW),
      { _tag: "Account", id: "main" },
    );
    assert.deepStrictEqual(
      choose(
        [signedIn({ email: null, organizationId: "org-def" }), brcToken],
        { ticketCode: "DEF-9", chrome: true },
        NONE,
        NOW,
      ),
      { _tag: "Account", id: "main" },
      "the organization also identifies the account",
    );
  });

  it("otherwise it is refused with the sign-in step, never run on Main or Spare", () => {
    for (const main of [
      signedIn({ email: "owner@example.com", organizationId: "org-own" }),
      signedIn(null),
    ]) {
      assert.deepStrictEqual(
        choose([main, spare, brcToken], { ticketCode: "DEF-9", chrome: true }, NONE, NOW),
        {
          _tag: "NoEligibleAccount",
          reason: "DEF tickets are tested on a DEF login with Chrome. Add it in Accounts & usage",
        },
      );
    }
  });

  it("while Chrome is signed into DEF, other tickets never run on it", () => {
    const main = signedIn(brcIdentity);
    assert.strictEqual(
      choose([main, spare, brcToken], { ticketCode: "JKLM-1", chrome: true }, NONE, NOW)._tag,
      "NoEligibleAccount",
    );
    assert.deepStrictEqual(
      choose([main, spare, brcToken], { ticketCode: "JKLM-1", chrome: false }, NONE, NOW),
      { _tag: "Account", id: "spare" },
    );
  });
});

describe("logins with their own Chrome", () => {
  const usable = (five: number | null) => meter(five, null, "usable");
  const who = (email: string, organizationId = `org-${email}`) => ({ email, organizationId });
  const main = account("main", usable(0.1), { kind: "signedIn", identity: who("me@main") });
  const login = (id: string, reservedFor: string | null, m = usable(0.5)) =>
    account(id, m, { kind: "signedIn", reservedFor, identity: who(id) });
  const def = login("login-def", "DEF");
  const brcToken = account("def-token", usable(0), { reservedFor: "DEF" });
  const spare = account("spare", usable(0));
  const chrome = (ticketCode: string) => ({ ticketCode, chrome: true });
  const plain = (ticketCode: string) => ({ ticketCode, chrome: false });
  const chosen = (accounts: ReadonlyArray<Account>, needs: ReturnType<typeof chrome>) => {
    const choice = choose(accounts, needs, NONE, NOW);
    return choice._tag === "Account" ? choice.id : choice._tag;
  };
  const dry = (of: Account): Account => ({ ...of, meter: meter(1, null, "dry") });
  const signedOut = (of: Account): Account => ({
    ...of,
    meter: meter(null, null, "needsSignIn"),
  });

  it("DEF main chats run on the DEF login and other main chats on Main", () => {
    const all = [main, def, brcToken, spare];
    assert.strictEqual(chosen(all, chrome("DEF-1")), "login-def");
    assert.strictEqual(chosen(all, chrome("WXYZ-1")), "main");
    // A DEF sub-session may use either DEF account, never Main or a spare one.
    assert.strictEqual(chosen(all, plain("DEF-1")), "def-token");
    assert.strictEqual(chosen([main, def, dry(brcToken), spare], plain("DEF-1")), "login-def");
    // Also when every other account is out, other tickets stay off the DEF login.
    assert.strictEqual(chosen([dry(main), def, dry(spare)], plain("WXYZ-1")), "Wait");
    assert.strictEqual(chosen([dry(main), def], chrome("WXYZ-1")), "Wait");
    // And a DEF chat waits for its login instead of going on without Chrome.
    assert.strictEqual(chosen([main, dry(def), brcToken], chrome("DEF-1")), "Wait");
  });

  it("two logins for one prefix share its tickets", () => {
    const roomier = login("login-def-2", "DEF", usable(0.2));
    assert.strictEqual(chosen([main, def, roomier], chrome("DEF-1")), "login-def-2");
    assert.strictEqual(chosen([main, def, dry(roomier)], chrome("DEF-1")), "login-def");
  });

  it("a new Chrome chat takes the open login with most room", () => {
    const work = login("login-work", null, usable(0.05));
    const other = login("login-other", null, usable(0.3));
    assert.strictEqual(chosen([main, work, other], chrome("WXYZ-1")), "login-work");
    assert.strictEqual(chosen([main, dry(work), other], chrome("WXYZ-1")), "main");
  });

  it("a signed-out or unconfirmed login runs nothing, also after the retry time", () => {
    const unconfirmed: Account = { ...def, identity: null };
    for (const lost of [signedOut(def), unconfirmed]) {
      for (const now of [NOW, NOW + SIGN_IN_RETRY_SECONDS * 2]) {
        assert.deepStrictEqual(choose([main, lost, spare], chrome("DEF-1"), NONE, now), {
          _tag: "NoEligibleAccount",
          reason: "The login-def login is signed out. Sign it in under Accounts & usage",
        });
      }
    }
    const work = signedOut(login("login-work", null, usable(0)));
    assert.strictEqual(chosen([main, work], plain("WXYZ-1")), "main");
    // Main keeps its own rule: tried once more after the pause.
    assert.strictEqual(
      choose([signedOut(main)], chrome("WXYZ-1"), NONE, NOW + SIGN_IN_RETRY_SECONDS)._tag,
      "Account",
    );
  });

  it("a sub-session at its limit never moves to a login that is not signed in", () => {
    const strained = account("a", meter(0.985, null, "low"));
    const plan = (accounts: ReadonlyArray<Account>) =>
      planTurnEnd({
        accounts,
        current: "a",
        needs: plain("WXYZ-1"),
        pinned: false,
        limitHit: true,
        fill: null,
        running: NONE,
        now: NOW + SIGN_IN_RETRY_SECONDS,
      }).relocation;
    const work = login("login-work", null, usable(0));
    assert.strictEqual(plan([strained, signedOut(work)])?._tag, "Wait");
    assert.strictEqual(plan([strained, { ...work, identity: null }])?._tag, "Wait");
    assert.deepInclude(plan([strained, work]), { _tag: "Move", to: "login-work" });
  });

  it("a Chrome chat waits at its account's limit while another login has room", () => {
    const work = login("login-work", null, usable(0));
    const resets = 9_000;
    const outUntil = (of: Account): Account => ({
      ...of,
      meter: { ...meter(1, null, "dry"), fiveHour: { utilization: 1, resetsAt: resets } },
    });
    for (const current of [main, login("login-other", null)]) {
      const accounts = [outUntil(current), work];
      const end = planTurnEnd({
        accounts,
        current: current.id,
        needs: chrome("WXYZ-1"),
        pinned: false,
        limitHit: true,
        fill: null,
        running: NONE,
        now: NOW,
      });
      assert.deepStrictEqual(end.relocation, { _tag: "Wait", until: resets });
      assert.deepStrictEqual(stay(accounts, chrome("WXYZ-1"), current.id, NOW), {
        _tag: "Wait",
        until: resets,
      });
      assert.deepStrictEqual(stay([current, work], chrome("WXYZ-1"), current.id, NOW), {
        _tag: "Account",
        id: current.id,
      });
    }
  });

  it("only a Chrome chat on an account it may use stays put", () => {
    const work = login("login-work", null);
    assert.isNull(stay([main, work], plain("WXYZ-1"), "main", NOW));
    assert.isNull(stay([main, work], chrome("WXYZ-1"), undefined, NOW));
    assert.isNull(stay([main, work], chrome("WXYZ-1"), "login-gone", NOW));
    assert.isNull(stay([main, spare], chrome("WXYZ-1"), "spare", NOW));
    assert.isNull(stay([main, def], chrome("WXYZ-1"), "login-def", NOW));
    assert.strictEqual(
      stay([main, signedOut(work)], chrome("WXYZ-1"), "login-work", NOW)?._tag,
      "NoEligibleAccount",
    );
  });

  it("when Main is signed in as the DEF account, other tickets are refused", () => {
    const asBrc: Account = { ...main, identity: who("login-def") };
    assert.strictEqual(chosen([asBrc, def], chrome("WXYZ-1")), "NoEligibleAccount");
    assert.strictEqual(chosen([asBrc, def, spare], plain("WXYZ-1")), "spare");
    // A colleague in the same organization is another account.
    const colleague: Account = { ...main, identity: who("me@main", "org-login-def") };
    assert.strictEqual(chosen([colleague, def], chrome("WXYZ-1")), "main");
  });

  it("isConfirmed needs both fields, and both equal", () => {
    const confirmed = { email: "def@example.com", organizationId: "org" };
    assert.isTrue(isConfirmed(confirmed, { email: " DEF@example.com ", organizationId: "org" }));
    for (const live of [
      null,
      { email: "def@example.com", organizationId: null },
      { email: null, organizationId: "org" },
      { email: "def@example.com", organizationId: "other" },
      { email: "other@example.com", organizationId: "org" },
    ]) {
      assert.isFalse(isConfirmed(confirmed, live), JSON.stringify(live));
      if (live?.email !== null && live?.organizationId !== null) continue;
      assert.isFalse(isConfirmed(live, live), JSON.stringify(live));
    }
    assert.isFalse(isConfirmed(null, null));
  });

  it("tells whether Chrome answered from what its tool said", () => {
    const asked = (tool: string, output: string, isError = false) =>
      chromeAnswer({ tool: `mcp__claude-in-chrome__${tool}`, output, isError });
    assert.strictEqual(asked("navigate", "Navigated to https://example.com/"), "answered");
    // Claude Code 2.1.353, as an error and as an ordinary answer.
    const missing = "Browser extension is not connected. Please ensure the extension is running";
    assert.strictEqual(asked("navigate", missing, true), "missing");
    assert.strictEqual(asked("tabs_context_mcp", missing), "missing");
    // No error at all when no Chrome is there for this account.
    assert.strictEqual(asked("list_connected_browsers", "[]"), "missing");
    assert.strictEqual(asked("list_connected_browsers", '[{"deviceId":"a"}]'), "answered");
    assert.strictEqual(asked("read_console_messages", "[]"), "answered");
    // Any other error says nothing about the connection.
    assert.isNull(asked("navigate", "Navigation timed out", true));
    assert.isNull(chromeAnswer({ tool: "Bash", output: missing, isError: false }));
  });
});
