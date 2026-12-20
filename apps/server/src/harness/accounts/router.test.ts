import { assert, describe, it } from "@effect/vitest";

import {
  applyRateLimit,
  applyUsageSnapshot,
  availableAt,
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
  pick,
  planTurnEnd,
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

const NO_NEEDS = { ticketCode: "INVR-1", chrome: false };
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
});

describe("account choice", () => {
  const main = account("main", meter(0.1, null, "usable"), { kind: "signedIn" });
  const second = account("second", meter(0.05, null, "usable"));
  const brc = account("brc", meter(0, null, "usable"), { reservedFor: "BRC" });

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

  it("BRC tickets run only on the BRC account and nothing else runs there", () => {
    assert.deepStrictEqual(
      choose([main, second, brc], { ticketCode: " brc-42 ", chrome: false }, NONE, NOW),
      { _tag: "Account", id: "brc" },
    );
    assert.deepStrictEqual(choose([main, brc], NO_NEEDS, NONE, NOW), {
      _tag: "Account",
      id: "main",
    });
    const dryBrc = { ...brc, meter: meter(1, null, "dry") };
    assert.deepStrictEqual(
      choose([main, second, dryBrc], { ticketCode: "BRC-42", chrome: false }, NONE, NOW),
      { _tag: "Wait", until: LATER },
    );
  });

  it("a BRC ticket with no BRC account is refused, not run elsewhere", () => {
    assert.strictEqual(
      choose([main, second], { ticketCode: "BRC-42", chrome: false }, NONE, NOW)._tag,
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

  it("a move never breaks the Chrome or BRC rules", () => {
    const main = account("main", meter(0.985, null, "low"), { kind: "signedIn" });
    assert.isNull(
      planTurnEnd({
        ...base,
        accounts: [main, roomy],
        current: "main",
        needs: { ...NO_NEEDS, chrome: true },
      }).relocation,
    );
    const brc = account("brc", meter(0.985, null, "low"), { reservedFor: "BRC" });
    assert.isNull(
      planTurnEnd({
        ...base,
        accounts: [brc, roomy],
        current: "brc",
        needs: { ticketCode: "BRC-1", chrome: false },
      }).relocation,
    );
    assert.isNull(
      planTurnEnd({
        ...base,
        accounts: [strained, account("brc", meter(0, null, "usable"), { reservedFor: "BRC" })],
      }).relocation,
      "a non-BRC ticket never moves onto the BRC account",
    );
  });
});

describe("Chrome signed into the BRC account", () => {
  const brcIdentity = { email: "dev@brc.example", organizationId: "org-brc" };
  const brcToken = account("brc", meter(0, null, "usable"), {
    reservedFor: "BRC",
    identity: brcIdentity,
  });
  const spare = account("spare", meter(0, null, "usable"));
  const signedIn = (identity: { email: string | null; organizationId: string | null } | null) =>
    account("main", meter(0.5, null, "usable"), { kind: "signedIn", identity });

  it("a BRC main session runs on the signed-in login when it is the BRC account", () => {
    const main = signedIn({ email: "DEV@brc.example", organizationId: null });
    assert.deepStrictEqual(
      choose([main, spare, brcToken], { ticketCode: "BRC-9", chrome: true }, NONE, NOW),
      { _tag: "Account", id: "main" },
    );
    assert.deepStrictEqual(
      choose(
        [signedIn({ email: null, organizationId: "org-brc" }), brcToken],
        { ticketCode: "BRC-9", chrome: true },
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
        choose([main, spare, brcToken], { ticketCode: "BRC-9", chrome: true }, NONE, NOW),
        { _tag: "NoEligibleAccount", reason: "Sign Claude in Chrome into the BRC account" },
      );
    }
  });

  it("while Chrome is signed into BRC, other tickets never run on it", () => {
    const main = signedIn(brcIdentity);
    assert.strictEqual(
      choose([main, spare, brcToken], { ticketCode: "INVR-1", chrome: true }, NONE, NOW)._tag,
      "NoEligibleAccount",
    );
    assert.deepStrictEqual(
      choose([main, spare, brcToken], { ticketCode: "INVR-1", chrome: false }, NONE, NOW),
      { _tag: "Account", id: "spare" },
    );
  });
});
