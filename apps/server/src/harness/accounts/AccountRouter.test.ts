import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ALWAYS_RESERVED_TICKET_PREFIXES } from "@t3tools/contracts/harnessAccounts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import {
  AccountChangeRefused,
  AccountRefused,
  AccountRouter,
  AccountWait,
  layer as accountRouterLayer,
  MAIN_ACCOUNT_ID,
} from "./AccountRouter.ts";
import { ensureLinkedHome } from "./linkedHome.ts";
import { EMPTY_METER } from "./meter.ts";
import type { Account } from "./router.ts";
import { temporaryHome, testHome } from "./testHome.testkit.ts";

const LATER = 4_000_000_000;

/** A fake `security` over an in-memory Keychain; it records every argv. */
const fakeKeychain = () => {
  const items = new Map<string, string>();
  const argvs: Array<ReadonlyArray<string>> = [];
  const done = (code: number, stdout = "") =>
    Effect.succeed({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) => {
      argvs.push(input.args);
      const service = input.args[input.args.indexOf("-s") + 1] ?? "";
      if (input.args[0] === "find-generic-password") {
        const token = items.get(service);
        return token === undefined ? done(44) : done(0, `${token}\n`);
      }
      if (input.args[0] === "delete-generic-password") return done(items.delete(service) ? 0 : 44);
      const line = /-s "([^"]+)" -a "harness" -w "((?:[^"\\]|\\.)*)"/.exec(input.stdin ?? "");
      if (line === null) return done(1);
      items.set(line[1]!, line[2]!.replace(/\\(.)/g, "$1"));
      return done(0);
    },
  });
  return { items, argvs, runner };
};

const testLayer = (
  keychain: ReturnType<typeof fakeKeychain>,
  files: Layer.Layer<FileSystem.FileSystem> = NodeServices.layer,
) =>
  accountRouterLayer.pipe(
    Layer.provide(files),
    Layer.provideMerge(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "harness-accounts-test-" }),
        Layer.succeed(ProcessRunner.ProcessRunner, keychain.runner),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
        // The owner's home holds ~/.claude.json, which says who the CLI is signed in as.
        temporaryHome,
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const needs = (ticketCode: string | null, chrome = false) => ({ ticketCode, chrome });
const full = (status: "allowed" | "rejected" = "rejected") =>
  ({ status, rateLimitType: "five_hour", utilization: 1, resetsAt: LATER }) as const;

describe("AccountRouter", () => {
  it.effect("tokens stay in Keychain and off every argv", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const added = yield* router.addTokenAccount({
        label: "Second",
        reservedFor: null,
        token: 's3kret "two"',
      });
      assert.strictEqual(keychain.items.get(`harness-account-${added.id}`), 's3kret "two"');
      assert.isFalse(keychain.argvs.flat().some((arg) => arg.includes("s3kret")));
      const config = yield* ServerConfig;
      const stored = yield* (yield* FileSystem.FileSystem).readFileString(
        `${config.stateDir}/harness-accounts.json`,
      );
      assert.notInclude(stored, "s3kret");
      // Main is full, so the new account takes the thread with its own token.
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full());
      const placement = yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") });
      assert.deepStrictEqual(placement, {
        accountId: added.id,
        token: 's3kret "two"',
        needs: needs("JKLM-1"),
        login: null,
      });
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a thread keeps its account until a turn end moves it at 98%", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const first = yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") });
      assert.deepStrictEqual(first, {
        accountId: MAIN_ACCOUNT_ID,
        token: null,
        needs: needs("JKLM-1"),
        login: null,
      });
      const second = yield* router.addTokenAccount({
        label: "Second",
        reservedFor: null,
        token: "b",
      });
      // A roomier account appearing does not move a running thread by itself.
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") })).accountId,
        MAIN_ACCOUNT_ID,
      );
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.985,
        resetsAt: LATER,
      });
      const plan = yield* router.settleTurn({
        threadId: "t1",
        needs: needs("JKLM-1"),
        limitHit: false,
        fill: 0.85,
      });
      assert.deepStrictEqual(plan, {
        relocation: { _tag: "Move", to: second.id, reason: "accountLow", continuation: false },
        rollover: 0.85,
      });
      assert.deepStrictEqual(
        yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") }),
        {
          accountId: second.id,
          token: "b",
          needs: needs("JKLM-1"),
          login: null,
        },
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a limit hit mid-turn marks the account dry and continues elsewhere", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const a = yield* router.addTokenAccount({ label: "A", reservedFor: null, token: "a" });
      const b = yield* router.addTokenAccount({ label: "B", reservedFor: null, token: "b" });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full());
      yield* router.setPin("t1", a.id);
      yield* router.setPin("t1", null);
      const plan = yield* router.settleTurn({
        threadId: "t1",
        needs: needs("JKLM-1"),
        limitHit: true,
        fill: null,
      });
      assert.deepStrictEqual(plan.relocation, {
        _tag: "Move",
        to: b.id,
        reason: "limitRefused",
        continuation: true,
      });
      const accounts = yield* router.list();
      assert.strictEqual(accounts.find((account) => account.id === a.id)?.meter.status, "dry");
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a limit hit counts anew on an account whose old mark is over", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const b = yield* router.addTokenAccount({ label: "B", reservedFor: null, token: "b" });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, { ...full(), resetsAt: 100 });
      yield* router.recordRateLimit(b.id, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.5,
        resetsAt: LATER,
      });
      yield* TestClock.adjust("200 seconds");
      const t1 = { threadId: "t1", needs: needs("JKLM-1") };
      assert.strictEqual((yield* router.placeThread(t1)).accountId, MAIN_ACCOUNT_ID);
      const plan = yield* router.settleTurn({ ...t1, limitHit: true, fill: null });
      assert.deepInclude(plan.relocation, { _tag: "Move", to: b.id });
      // The account that just refused must not look like the roomiest one to the next chat.
      const next = yield* router.placeThread({ threadId: "t2", needs: needs("JKLM-2") });
      assert.strictEqual(next.accountId, b.id);
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("waits when every account is dry", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full());
      const error = yield* router
        .placeThread({ threadId: "t1", needs: needs("JKLM-1") })
        .pipe(Effect.flip);
      assert.instanceOf(error, AccountWait);
      assert.strictEqual((error as AccountWait).until, LATER);
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a dry mark the stream never announced lapses after 15 minutes", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") });
      yield* router.settleTurn({
        threadId: "t1",
        needs: needs("JKLM-1"),
        limitHit: true,
        fill: null,
      });
      const waiting = router.placeThread({ threadId: "t2", needs: needs("JKLM-2") });
      const held = yield* Effect.flip(waiting);
      assert.instanceOf(held, AccountWait);
      yield* TestClock.adjust("14 minutes");
      assert.instanceOf(yield* Effect.flip(waiting), AccountWait);
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual((yield* waiting).accountId, MAIN_ACCOUNT_ID);
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a pin holds the thread but never breaks the DEF or Chrome rules", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const def = yield* router.addTokenAccount({ label: "DEF", reservedFor: "def", token: "c" });
      const other = yield* router.addTokenAccount({
        label: "Other",
        reservedFor: null,
        token: "o",
      });
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "def", needs: needs("DEF-7") })).accountId,
        def.id,
      );
      yield* router.setPin("def", other.id);
      assert.instanceOf(
        yield* router.placeThread({ threadId: "def", needs: needs("DEF-7") }).pipe(Effect.flip),
        AccountRefused,
      );
      yield* router.setPin("main", other.id);
      assert.instanceOf(
        yield* router
          .placeThread({ threadId: "main", needs: needs("JKLM-1", true) })
          .pipe(Effect.flip),
        AccountRefused,
      );
      yield* router.setPin("pinned", other.id);
      yield* router.recordRateLimit(other.id, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.99,
        resetsAt: LATER,
      });
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "pinned", needs: needs("JKLM-1") })).accountId,
        other.id,
      );
      const plan = yield* router.settleTurn({
        threadId: "pinned",
        needs: needs("JKLM-1"),
        limitHit: false,
        fill: null,
      });
      assert.isNull(plan.relocation, "a pinned thread is never moved");
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("removing an account re-places its threads but keeps a pin refused", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const gone = yield* router.addTokenAccount({ label: "Gone", reservedFor: null, token: "g" });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full("allowed"));
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") })).accountId,
        gone.id,
      );
      yield* router.setPin("t2", gone.id);
      yield* router.removeAccount(gone.id);
      assert.isFalse(keychain.items.has(`harness-account-${gone.id}`));
      assert.instanceOf(
        yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") }).pipe(Effect.flip),
        AccountWait,
      );
      assert.instanceOf(
        yield* router.placeThread({ threadId: "t2", needs: needs("JKLM-1") }).pipe(Effect.flip),
        AccountRefused,
      );
      assert.instanceOf(
        yield* router.removeAccount(MAIN_ACCOUNT_ID).pipe(Effect.flip),
        AccountChangeRefused,
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a pinned thread whose account runs dry moves to the roomiest allowed account", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const a = yield* router.addTokenAccount({ label: "A", reservedFor: null, token: "a" });
      const b = yield* router.addTokenAccount({ label: "B", reservedFor: null, token: "b" });
      yield* router.addTokenAccount({ label: "DEF", reservedFor: "DEF", token: "c" });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full("allowed"));
      yield* router.setPin("t1", a.id);
      const plan = yield* router.settleTurn({
        threadId: "t1",
        needs: needs("JKLM-1"),
        limitHit: true,
        fill: null,
      });
      assert.deepStrictEqual(plan.relocation, {
        _tag: "Move",
        to: b.id,
        reason: "limitRefused",
        continuation: true,
      });
      // A pin whose account is out no longer holds when the thread is placed again.
      yield* router.setPin("t2", a.id);
      assert.deepStrictEqual(
        yield* router.placeThread({ threadId: "t2", needs: needs("JKLM-1") }),
        {
          accountId: b.id,
          token: "b",
          needs: needs("JKLM-1"),
          login: null,
        },
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a DEF main session uses Chrome only when it is signed into the DEF account", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const claudeJson = `${yield* testHome}/.claude.json`;
      const signIn = (emailAddress: string) =>
        fs.writeFileString(
          claudeJson,
          JSON.stringify({ oauthAccount: { emailAddress, organizationUuid: "org-x" } }),
        );
      const def = yield* router.addTokenAccount({ label: "DEF", reservedFor: "DEF", token: "c" });
      yield* router.addTokenAccount({ label: "Spare", reservedFor: null, token: "s" });
      yield* router.setIdentity(def.id, { email: "dev@def.example", organizationId: null });

      yield* signIn("owner@example.com");
      const refused = yield* router
        .placeThread({ threadId: "main-1", needs: needs("DEF-9", true) })
        .pipe(Effect.flip);
      assert.instanceOf(refused, AccountRefused);
      assert.strictEqual(
        refused.message,
        "No account may run this session: DEF tickets are tested on a DEF login with Chrome. Add it in Accounts & usage.",
      );

      yield* signIn("dev@def.example");
      assert.deepStrictEqual(
        yield* router.placeThread({ threadId: "main-1", needs: needs("DEF-9", true) }),
        { accountId: MAIN_ACCOUNT_ID, token: null, needs: needs("DEF-9", true), login: null },
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("an account whose token is gone is marked and passed over", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const lost = yield* router.addTokenAccount({ label: "Lost", reservedFor: null, token: "x" });
      keychain.items.clear();
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.5,
        resetsAt: LATER,
      });
      const placement = yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") });
      assert.deepStrictEqual(placement, {
        accountId: MAIN_ACCOUNT_ID,
        token: null,
        needs: needs("JKLM-1"),
        login: null,
      });
      const accounts = yield* router.list();
      assert.strictEqual(
        accounts.find((account) => account.id === lost.id)?.meter.status,
        "needsSignIn",
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a unit without its own code runs under its parent's ticket, on its account", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const def = yield* router.addTokenAccount({ label: "DEF", reservedFor: "DEF", token: "c" });
      yield* router.addTokenAccount({ label: "Spare", reservedFor: null, token: "s" });
      yield* router.placeThread({ threadId: "coordinator", needs: needs("DEF-7") });
      const unit = yield* router.placeThread({
        threadId: "unit",
        needs: needs(null),
        parents: [null, "coordinator"],
      });
      assert.deepStrictEqual(unit, {
        accountId: def.id,
        token: "c",
        needs: needs("DEF-7"),
        login: null,
      });
      // A grandchild finds it through the unit's own placement.
      assert.strictEqual(
        (yield* router.placeThread({
          threadId: "grandchild",
          needs: needs(null),
          parents: ["unit"],
        })).accountId,
        def.id,
      );
      assert.deepStrictEqual(yield* router.resolveNeeds("unit", needs(null)), needs("DEF-7"));
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("an unattended run gets no Chrome, so it may run on a token account", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const spare = yield* router.addTokenAccount({
        label: "Spare",
        reservedFor: null,
        token: "s",
      });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full("allowed"));
      yield* router.markUnattended("night");
      yield* router.markUnattended("owned");
      // The owner's first message in an unattended thread makes it attended again.
      yield* router.markAttended("owned");
      assert.deepStrictEqual(
        yield* router.resolveNeeds("owned", needs("JKLM-1", true)),
        needs("JKLM-1", true),
      );
      assert.deepStrictEqual(
        yield* router.resolveNeeds("night", needs("JKLM-1", true)),
        needs("JKLM-1"),
      );
      const placement = yield* router.placeThread({
        threadId: "night",
        needs: needs("JKLM-1", true),
      });
      assert.deepStrictEqual(placement, {
        accountId: spare.id,
        token: "s",
        needs: needs("JKLM-1"),
        login: null,
      });
      // An attended main session with the same needs still keeps to Chrome.
      assert.instanceOf(
        yield* router
          .placeThread({ threadId: "day", needs: needs("JKLM-1", true) })
          .pipe(Effect.flip),
        AccountWait,
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a wait chooses under the DEF reservation and survives a restart", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const def = yield* router.addTokenAccount({ label: "DEF", reservedFor: "DEF", token: "c" });
      yield* router.setIdentity(def.id, { email: "dev@def.example", organizationId: null });
      yield* fs.writeFileString(
        `${yield* testHome}/.claude.json`,
        JSON.stringify({ oauthAccount: { emailAddress: "owner@example.com" } }),
      );
      // Main is signed in as someone else, so a DEF Chrome session has nowhere to go.
      assert.strictEqual(
        (yield* router.chooseFor({ threadId: "t1", needs: needs("DEF-1", true) }))._tag,
        "NoEligibleAccount",
      );
      assert.deepStrictEqual(
        yield* router.chooseFor({ threadId: "t1", needs: needs("JKLM-1", true) }),
        {
          _tag: "Account",
          id: MAIN_ACCOUNT_ID,
        },
      );
      yield* router.setWaiting("t1", needs("JKLM-1", true));
      assert.deepStrictEqual(yield* router.waits(), { t1: needs("JKLM-1", true) });
      yield* router.setWaiting("t1", null);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("waits and unattended marks survive a restart through the state file", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig;
      const file = `${stateDir}/harness-accounts.json`;
      // A file written before waits and marks existed still loads, with none of either.
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(file, JSON.stringify({ accounts: [], placements: {} }));
      const first = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      assert.deepStrictEqual(yield* first.waits(), {});
      yield* first.setWaiting("t1", needs("JKLM-1", true));
      yield* first.markUnattended("night");
      const stored = JSON.parse(yield* fs.readFileString(file)) as Record<string, unknown>;
      assert.deepStrictEqual(stored.waits, { t1: { ticketCode: "JKLM-1", chrome: true } });
      assert.deepStrictEqual(stored.unattended, ["night"]);
      // A new router over the same file: the server after a restart.
      const second = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      assert.deepStrictEqual(yield* second.waits(), { t1: needs("JKLM-1", true) });
      assert.deepStrictEqual(
        yield* second.resolveNeeds("night", needs("JKLM-1", true)),
        needs("JKLM-1"),
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("waits stored by older builds still load, accounts and all", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(
        `${stateDir}/harness-accounts.json`,
        JSON.stringify({
          accounts: [],
          placements: { limited: { accountId: "main", pinned: false } },
          waits: {
            // Until 2026-12-21: a wait for an account, without the run it was for.
            limited: { ticketCode: "JKLM-1", chrome: true },
            // On 2026-12-22: a wait for Claude, before waits for an account named their run too.
            offline: { ticketCode: null, chrome: false, cut: { runId: "run-1", tries: 2 } },
          },
        }),
      );
      const router = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      assert.deepStrictEqual(yield* router.waits(), {
        limited: { ticketCode: "JKLM-1", chrome: true },
        offline: {
          ticketCode: null,
          chrome: false,
          cut: { runId: "run-1", reason: "unreachable", tries: 2 },
        },
      });
      assert.deepStrictEqual(Object.keys(yield* router.placements()), ["limited"]);
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("removing an unknown account deletes no Keychain item", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      keychain.items.set("harness-account-scheduled-seals", "ledger");
      yield* router.removeAccount("scheduled-seals");
      assert.strictEqual(keychain.items.get("harness-account-scheduled-seals"), "ledger");
      assert.isFalse(keychain.argvs.some((argv) => argv[0] === "delete-generic-password"));
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("an archived thread gives up its placement, pin, mark and wait", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.placeThread({ threadId: "t1", needs: needs("JKLM-1") });
      yield* router.setPin("t1", MAIN_ACCOUNT_ID);
      yield* router.markUnattended("t1");
      yield* router.setWaiting("t1", needs("JKLM-1"));
      yield* router.dropThread("t1");
      assert.deepStrictEqual(yield* router.placements(), {});
      assert.deepStrictEqual(yield* router.waits(), {});
      assert.deepStrictEqual(
        yield* router.resolveNeeds("t1", needs("JKLM-1", true)),
        needs("JKLM-1", true),
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a sign-in failure clears once a turn runs on the account again", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.markNeedsSignIn(MAIN_ACCOUNT_ID);
      const status = () =>
        router
          .list()
          .pipe(Effect.map((all) => all.find((a) => a.id === MAIN_ACCOUNT_ID)?.meter.status));
      assert.strictEqual(yield* status(), "needsSignIn");
      yield* router.markSignedIn(MAIN_ACCOUNT_ID);
      assert.strictEqual(yield* status(), "usable");
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("the agent shell profile unsets every server-only key", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const zshrc = yield* fs.readFileString(`${router.agentShell.zdotdir}/.zshrc`);
      const own = `${yield* testHome}/.zshrc`;
      assert.include(zshrc, `[ -r '${own}' ] && . '${own}'`);
      assert.notInclude(zshrc, "INVOYER_API_TOKEN");
      for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "HARNESS_PROOF_TOKEN"]) {
        assert.include(zshrc, key);
        assert.include(yield* fs.readFileString(router.agentShell.envFile), key);
      }
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  // The shipped rule keeps its tickets apart, also without an account for them.
  const RESERVED = ALWAYS_RESERVED_TICKET_PREFIXES[0]!;
  const RESERVED_TICKET = `${RESERVED}-1`;
  const DEF = { email: "def@example.com", organizationId: "org-def" };
  const loginAccount = (slug: string, over: Partial<Account> = {}): Account => ({
    id: `login-${slug}`,
    label: slug.toUpperCase(),
    kind: "signedIn",
    reservedFor: slug === "def" ? RESERVED : null,
    identity: DEF,
    meter: EMPTY_METER,
    ...over,
  });
  const signInAs = Effect.fnUntraced(function* (slug: string, identity: Account["identity"]) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(
      `${yield* testHome}/.claude-logins/${slug}/.claude/.claude.json`,
      JSON.stringify({
        oauthAccount: {
          emailAddress: identity?.email ?? undefined,
          organizationUuid: identity?.organizationId ?? undefined,
        },
      }),
    );
  });
  /** A login the owner added and confirmed, with its folder and sign-in. */
  const withLogin = Effect.fnUntraced(function* (slug: string, over: Partial<Account> = {}) {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* testHome;
    yield* fs.makeDirectory(`${home}/.claude`, { recursive: true });
    yield* fs.writeFileString(`${home}/.claude/settings.json`, "{}");
    yield* fs.writeFileString(
      `${home}/.claude.json`,
      JSON.stringify({ mcpServers: { paper: { command: "paper-mcp" } } }),
    );
    const login = loginAccount(slug, over);
    const dir = yield* ensureLinkedHome({ home, slug });
    yield* signInAs(slug, login.identity);
    yield* (yield* AccountRouter).saveLogin(login);
    return { login, dir };
  });
  const statusOf = (id: string) =>
    Effect.flatMap(AccountRouter, (router) => router.list()).pipe(
      Effect.map((all) => all.find((entry) => entry.id === id)?.meter.status),
    );
  const refusal = (threadId: string, ticketCode: string, chrome = true) =>
    Effect.flatMap(AccountRouter, (router) =>
      router.placeThread({ threadId, needs: needs(ticketCode, chrome) }),
    ).pipe(
      Effect.flip,
      Effect.map((error) => {
        assert.instanceOf(error, AccountRefused);
        return error.message.replace("No account may run this session: ", "");
      }),
    );

  it.effect("placing a DEF chat hands out the login's folder and the owner's servers", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login, dir } = yield* withLogin("def");
      assert.deepStrictEqual(
        yield* router.placeThread({ threadId: "t1", needs: needs(RESERVED_TICKET, true) }),
        {
          accountId: login.id,
          token: null,
          needs: needs(RESERVED_TICKET, true),
          login: {
            configDir: dir,
            label: "DEF",
            email: "def@example.com",
            mcpServers: { paper: { command: "paper-mcp" } },
          },
        },
      );
      assert.isNull((yield* router.placeThread({ threadId: "t2", needs: needs("WXYZ-1") })).login);
      // Its own entry in the state file: an older version drops it, and then refuses DEF.
      const { stateDir } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const file = `${stateDir}/harness-accounts.json`;
      const stored = JSON.parse(yield* fs.readFileString(file)) as Record<string, unknown>;
      assert.deepStrictEqual(
        (stored.accounts as ReadonlyArray<Account>).map(({ id }) => id),
        [MAIN_ACCOUNT_ID],
      );
      const second = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      assert.strictEqual(
        (yield* second.placeThread({ threadId: "t1", needs: needs(RESERVED_TICKET, true) }))
          .accountId,
        login.id,
      );
      const { logins: _dropped, ...older } = stored;
      yield* fs.writeFileString(file, JSON.stringify(older));
      assert.include(
        yield* refusal("t1", RESERVED_TICKET),
        `${RESERVED} tickets are tested on a ${RESERVED} login`,
      );
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("refuses when a shared link was replaced, naming it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { dir } = yield* withLogin("def");
      yield* fs.remove(`${dir}/hooks`);
      yield* fs.makeDirectory(`${dir}/hooks`);
      assert.strictEqual(
        yield* refusal("t1", RESERVED_TICKET),
        "The DEF login no longer shares your rules (hooks). Nothing ran.",
      );
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("refuses when the folder is signed in as someone else, also from the same firm", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("def");
      yield* signInAs("def", { email: "other@example.com", organizationId: "org-def" });
      const wrong =
        "The DEF login is now signed in as other@example.com, not def@example.com. Nothing ran. Check it under Accounts & usage.";
      assert.strictEqual(yield* refusal("t1", RESERVED_TICKET), wrong);
      assert.strictEqual(yield* statusOf(login.id), "needsSignIn");
      // The next try says the same: the mark does not hide who is signed in.
      assert.strictEqual(yield* refusal("t1", RESERVED_TICKET), wrong);
      assert.strictEqual(yield* refusal("t2", RESERVED_TICKET, false), wrong);
      // Back as the confirmed account, one good turn or the owner's click clears it.
      yield* router.markSignedIn(login.id);
      assert.strictEqual(yield* statusOf(login.id), "needsSignIn");
      yield* signInAs("def", DEF);
      yield* router.markSignedIn(login.id);
      assert.strictEqual(yield* statusOf(login.id), "usable");
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("a chat on a signed-out login is refused, not started; a sub-session goes on", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("work");
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full());
      for (const [threadId, chrome] of [
        ["main", true],
        ["unit", false],
      ] as const) {
        const placed = yield* router.placeThread({ threadId, needs: needs("WXYZ-1", chrome) });
        assert.strictEqual(placed.accountId, login.id);
      }
      yield* router.markNeedsSignIn(login.id);
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.1,
        resetsAt: LATER,
      });
      const signedOut = "The WORK login is signed out. Sign it in under Accounts & usage.";
      assert.strictEqual(yield* refusal("main", "WXYZ-1"), signedOut);
      yield* TestClock.adjust("1 day");
      assert.strictEqual(yield* refusal("main", "WXYZ-1"), signedOut);
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "unit", needs: needs("WXYZ-1") })).accountId,
        MAIN_ACCOUNT_ID,
      );
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("nothing that another chat reports clears a login's mark", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("work");
      yield* router.markNeedsSignIn(login.id);
      yield* router.recordRateLimit(login.id, { status: "allowed" });
      yield* router.recordUsageSnapshot(login.id, {
        five_hour: { utilization: 10, resets_at: "2096-10-02T07:06:40.000Z" },
      });
      assert.strictEqual(yield* statusOf(login.id), "needsSignIn");
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("limits are asked at a quiet pace, and never where a sign-in is needed", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("work");
      const token = yield* router.addTokenAccount({ label: "T", reservedFor: null, token: "t" });
      const asked: Array<string> = [];
      const five_hour = { utilization: 42, resets_at: "2096-10-02T07:06:40.000Z" };
      let answer: { five_hour: typeof five_hour } | null = { five_hour };
      yield* router.readLimitsWith((account) =>
        Effect.sync(() => {
          asked.push(account.id);
          return answer;
        }),
      );
      const shares = Effect.map(router.list(), (all) =>
        all.map((account) => [account.id, account.meter.fiveHour?.utilization]),
      );
      yield* router.askLimits();
      assert.deepStrictEqual(asked.splice(0), [MAIN_ACCOUNT_ID, login.id]);
      assert.deepStrictEqual(Object.fromEntries(yield* shares), {
        [MAIN_ACCOUNT_ID]: 0.42,
        [login.id]: 0.42,
        [token.id]: undefined,
      });
      yield* TestClock.adjust("4 minutes");
      yield* router.askLimits();
      yield* router.askLimits(login.id);
      assert.deepStrictEqual(asked, []);

      // A failed question changes nothing, and waits its turn like any other.
      yield* TestClock.adjust("1 minute");
      answer = null;
      const before = yield* router.list();
      yield* router.askLimits(login.id);
      yield* router.askLimits(login.id);
      assert.deepStrictEqual(asked.splice(0), [login.id]);
      assert.deepStrictEqual(yield* router.list(), before);

      // Numbers that arrived another way count as asked.
      yield* router.recordUsageSnapshot(MAIN_ACCOUNT_ID, { five_hour });
      yield* router.askLimits();
      assert.deepStrictEqual(asked, []);

      yield* TestClock.adjust("1 hour");
      yield* router.markNeedsSignIn(login.id);
      yield* router.markNeedsSignIn(MAIN_ACCOUNT_ID);
      yield* router.askLimits();
      yield* router.askLimits(token.id);
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("limits read while a login is being signed in are dropped", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("work");
      let changing = false;
      yield* router.refuseWhile((id) => Effect.succeed(changing && id === login.id));
      yield* router.readLimitsWith(() =>
        Effect.sync(() => {
          changing = true;
          return { five_hour: { utilization: 42, resets_at: "2096-10-02T07:06:40.000Z" } };
        }),
      );
      yield* router.askLimits(login.id);
      const after = (yield* router.list()).find((account) => account.id === login.id);
      assert.isNull(after?.meter.fiveHour);
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("a started Chrome chat waits for its own account, also after a restart", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("work");
      const t1 = { threadId: "t1", needs: needs("WXYZ-1", true) };
      assert.strictEqual((yield* router.placeThread(t1)).accountId, login.id);
      yield* router.recordRateLimit(login.id, full());
      const second = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      for (const each of [router, second]) {
        const wait = yield* each.placeThread(t1).pipe(Effect.flip);
        assert.instanceOf(wait, AccountWait);
        assert.strictEqual((wait as AccountWait).until, LATER);
        assert.deepStrictEqual(yield* each.chooseFor(t1), { _tag: "Wait", until: LATER });
      }
      // Main has room, and a new chat takes it.
      const other = { threadId: "t2", needs: needs("WXYZ-2", true) };
      assert.deepStrictEqual(yield* router.chooseFor(other), {
        _tag: "Account",
        id: MAIN_ACCOUNT_ID,
      });
      // Once the login is gone, the chat is placed anew.
      yield* router.dropLogin(login.id);
      assert.strictEqual((yield* router.placeThread(t1)).accountId, MAIN_ACCOUNT_ID);
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("a login whose file cannot be read for a moment is not taken for another", () => {
    /** What the next reads of the login's file give, in this order; then what is on disk. */
    const reads: Array<Effect.Effect<string, PlatformError.PlatformError>> = [];
    let asked = Deferred.makeUnsafe<void>();
    const held = Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (fs) => ({
        ...fs,
        readFileString: (path: string) => {
          const next = path.endsWith("/def/.claude/.claude.json") ? reads.shift() : undefined;
          return next === undefined
            ? fs.readFileString(path)
            : Effect.andThen(Deferred.succeed(asked, undefined), next);
        },
      })),
    ).pipe(Layer.provide(NodeServices.layer));
    const missing = Effect.fail(
      PlatformError.systemError({
        _tag: "NotFound",
        module: "FileSystem",
        method: "readFileString",
      }),
    );
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const { login, dir } = yield* withLogin("def");
      const written = Effect.succeed(yield* fs.readFileString(`${dir}/.claude.json`));
      const checked = Effect.fnUntraced(function* (...given: typeof reads) {
        reads.push(...given);
        asked = yield* Deferred.make<void>();
        const check = yield* Effect.forkChild(router.checkLogin(login.id));
        yield* Deferred.await(asked);
        yield* TestClock.adjust("249 millis");
        assert.isUndefined(check.pollUnsafe());
        yield* TestClock.adjust("1 millis");
        const holds = yield* Fiber.join(check);
        assert.lengthOf(reads, 0);
        return holds;
      });
      for (const cut of [
        Effect.succeed('{"oauthAccount":{"emailAdd'),
        Effect.succeed(""),
        missing,
      ]) {
        assert.isTrue(yield* checked(cut, written));
        assert.strictEqual(yield* statusOf(login.id), "usable");
      }
      assert.isFalse(yield* checked(missing, missing));
      assert.strictEqual(yield* statusOf(login.id), "needsSignIn");
    }).pipe(Effect.provide(testLayer(fakeKeychain(), held)));
  });

  it.effect("only a login is compared with who is signed in now", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("def");
      assert.isTrue(yield* router.checkLogin(login.id));
      assert.isTrue(yield* router.checkLogin(MAIN_ACCOUNT_ID));
      assert.isTrue(yield* router.checkLogin("gone"));
      yield* signInAs("def", null);
      assert.isFalse(yield* router.checkLogin(login.id));
      assert.strictEqual(yield* statusOf(login.id), "needsSignIn");
      assert.strictEqual(yield* statusOf(MAIN_ACCOUNT_ID), "usable");
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("a sign-in or removal that begins while a chat starts stops that start", () => {
    /** Runs once, when the chosen login's folder is being checked. */
    let meanwhile: Effect.Effect<void> = Effect.void;
    const watched = Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (fs) => ({
        ...fs,
        readLink: (path: string) =>
          Effect.suspend(() => {
            const run = meanwhile;
            meanwhile = Effect.void;
            return Effect.andThen(run, fs.readLink(path));
          }),
      })),
    ).pipe(Layer.provide(NodeServices.layer));
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("def");
      meanwhile = Effect.orDie(router.markNeedsSignIn(login.id));
      assert.include(yield* refusal("t1", RESERVED_TICKET), "The DEF login is signed out.");
      yield* router.markSignedIn(login.id);
      let changing = false;
      yield* router.refuseWhile(() => Effect.sync(() => changing));
      meanwhile = Effect.sync(() => void (changing = true));
      assert.include(
        yield* refusal("t1", RESERVED_TICKET),
        "The DEF login is being signed in or removed.",
      );
      changing = false;
      yield* router.placeThread({ threadId: "t1", needs: needs(RESERVED_TICKET, true) });
      meanwhile = Effect.orDie(router.dropLogin(login.id));
      assert.include(
        yield* refusal("t2", RESERVED_TICKET),
        `${RESERVED} tickets are tested on a ${RESERVED} login with Chrome. Add it in Accounts & usage.`,
      );
    }).pipe(Effect.provide(testLayer(fakeKeychain(), watched)));
  });

  it.effect("a new chat passes over an open login that may not start, and is not tied to it", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const { login, dir } = yield* withLogin("work");
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.5,
        resetsAt: LATER,
      });
      const place = (threadId: string) =>
        Effect.map(
          router.placeThread({ threadId, needs: needs("WXYZ-1", true) }),
          ({ accountId }) => accountId,
        );
      assert.strictEqual(yield* place("old"), login.id);
      yield* fs.remove(`${dir}/hooks`);
      yield* fs.makeDirectory(`${dir}/hooks`);
      assert.strictEqual(yield* place("new"), MAIN_ACCOUNT_ID);
      // The chat whose pages are in that Chrome does not move to another one by itself.
      assert.include(yield* refusal("old", "WXYZ-1"), "no longer shares your rules (hooks)");
      assert.strictEqual((yield* router.placements())["old"]?.accountId, login.id);
      // While its sign-in changes, waiting runs are not told that it has room either.
      yield* fs.remove(`${dir}/hooks`);
      yield* router.refuseWhile((id) => Effect.succeed(id === login.id));
      const next = { threadId: "next", needs: needs("WXYZ-1", true) };
      assert.deepStrictEqual(yield* router.chooseFor(next), {
        _tag: "Account",
        id: MAIN_ACCOUNT_ID,
      });
      assert.strictEqual(yield* place("next"), MAIN_ACCOUNT_ID);
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("a running session goes on only while its login holds", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("def");
      assert.isTrue(yield* router.mayGoOn("never-started"));
      yield* router.placeThread({ threadId: "t1", needs: needs(RESERVED_TICKET, true) });
      yield* router.placeThread({ threadId: "t2", needs: needs("WXYZ-1", true) });
      assert.deepStrictEqual(yield* router.chatsOf(login.id), ["t1"]);
      assert.isTrue(yield* router.mayGoOn("t1"));
      yield* router.markNeedsSignIn(login.id);
      assert.isFalse(yield* router.mayGoOn("t1"));
      yield* router.markSignedIn(login.id);
      yield* signInAs("def", { email: "other@example.com", organizationId: "org-def" });
      assert.isFalse(yield* router.mayGoOn("t1"));
      yield* router.dropLogin(login.id);
      assert.isFalse(yield* router.mayGoOn("t1"));
      yield* router.markNeedsSignIn(MAIN_ACCOUNT_ID);
      assert.isTrue(yield* router.mayGoOn("t2"));
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("without extra logins a rollover chooses its account as before", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const spare = yield* router.addTokenAccount({ label: "S", reservedFor: null, token: "s" });
      const unit = needs("WXYZ-1", false);
      yield* router.setPin("chat", MAIN_ACCOUNT_ID);
      yield* router.placeThread({ threadId: "chat", needs: unit });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.5,
        resetsAt: LATER,
      });
      yield* router.carryChrome("chat", "chat-next");
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "chat-next", needs: unit })).accountId,
        spare.id,
      );
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect("the thread a Chrome chat rolls over into stays in the same Chrome", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const { login } = yield* withLogin("work");
      const spare = yield* router.addTokenAccount({ label: "S", reservedFor: null, token: "s" });
      const at = (utilization: number) =>
        ({ status: "allowed", rateLimitType: "five_hour", utilization, resetsAt: LATER }) as const;
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, at(0.5));
      const chrome = needs("WXYZ-1", true);
      yield* router.placeThread({ threadId: "chat", needs: chrome });
      yield* router.setPin("chat", login.id);
      yield* router.recordRateLimit(login.id, at(0.9));
      yield* router.carryChrome("chat", "chat-next");
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "chat-next", needs: chrome })).accountId,
        login.id,
      );
      assert.isFalse((yield* router.placements())["chat-next"]?.pinned);
      // An unattended run has no Chrome to stay in: its next thread takes the roomiest account.
      yield* router.markUnattended("night");
      yield* router.recordRateLimit(spare.id, full());
      yield* router.placeThread({ threadId: "night", needs: chrome });
      yield* router.carryChrome("night", "night-next");
      yield* router.carryChrome("unknown", "other");
      assert.notProperty(yield* router.placements(), "night-next");
      assert.notProperty(yield* router.placements(), "other");
    }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );

  it.effect(
    "a Chrome answer is kept per account; a second one within a minute is not written",
    () =>
      Effect.gen(function* () {
        const router = yield* AccountRouter;
        const { login } = yield* withLogin("work");
        assert.deepStrictEqual(yield* router.chromeSeen(), {});
        yield* TestClock.adjust("100 seconds");
        yield* router.recordChrome(login.id, "answered");
        yield* TestClock.adjust("59 seconds");
        yield* router.recordChrome(login.id, "answered");
        const answered = { state: "answered", at: 100 } as const;
        assert.deepStrictEqual(yield* router.chromeSeen(), { [login.id]: answered });
        // A change is told at once, and so is the same answer after a minute.
        yield* router.recordChrome(login.id, "missing");
        assert.deepStrictEqual((yield* router.chromeSeen())[login.id], {
          state: "missing",
          at: 159,
        });
        yield* TestClock.adjust("61 seconds");
        yield* router.recordChrome(login.id, "missing");
        yield* router.recordChrome("gone", "answered");
        const second = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
        assert.deepStrictEqual(yield* second.chromeSeen(), {
          [login.id]: { state: "missing", at: 220 },
        });
        yield* router.dropLogin(login.id);
        assert.deepStrictEqual(yield* router.chromeSeen(), {});
      }).pipe(Effect.provide(testLayer(fakeKeychain()))),
  );
});
