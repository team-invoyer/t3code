import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import {
  AccountRefused,
  AccountRouter,
  AccountWait,
  layer as accountRouterLayer,
  MAIN_ACCOUNT_ID,
} from "./AccountRouter.ts";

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

const testLayer = (keychain: ReturnType<typeof fakeKeychain>) =>
  accountRouterLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "harness-accounts-test-" }),
        Layer.succeed(ProcessRunner.ProcessRunner, keychain.runner),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
        // The owner's home holds ~/.claude.json, which says who the CLI is signed in as.
        Layer.effect(
          HostProcess.HomeDirectory,
          Effect.flatMap(FileSystem.FileSystem, (fs) =>
            fs.makeTempDirectoryScoped({ prefix: "harness-accounts-home-" }),
          ),
        ),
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
      const placement = yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") });
      assert.deepStrictEqual(placement, {
        accountId: added.id,
        token: 's3kret "two"',
        needs: needs("INVR-1"),
      });
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a thread keeps its account until a turn end moves it at 98%", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const first = yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") });
      assert.deepStrictEqual(first, {
        accountId: MAIN_ACCOUNT_ID,
        token: null,
        needs: needs("INVR-1"),
      });
      const second = yield* router.addTokenAccount({
        label: "Second",
        reservedFor: null,
        token: "b",
      });
      // A roomier account appearing does not move a running thread by itself.
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") })).accountId,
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
        needs: needs("INVR-1"),
        limitHit: false,
        fill: 0.85,
      });
      assert.deepStrictEqual(plan, {
        relocation: { _tag: "Move", to: second.id, reason: "accountLow", continuation: false },
        rollover: 0.85,
      });
      assert.deepStrictEqual(
        yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") }),
        {
          accountId: second.id,
          token: "b",
          needs: needs("INVR-1"),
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
        needs: needs("INVR-1"),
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

  it.effect("waits when every account is dry", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full());
      const error = yield* router
        .placeThread({ threadId: "t1", needs: needs("INVR-1") })
        .pipe(Effect.flip);
      assert.instanceOf(error, AccountWait);
      assert.strictEqual((error as AccountWait).until, LATER);
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a dry mark the stream never announced lapses after 15 minutes", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") });
      yield* router.settleTurn({
        threadId: "t1",
        needs: needs("INVR-1"),
        limitHit: true,
        fill: null,
      });
      const waiting = router.placeThread({ threadId: "t2", needs: needs("INVR-2") });
      const held = yield* Effect.flip(waiting);
      assert.instanceOf(held, AccountWait);
      yield* TestClock.adjust("14 minutes");
      assert.instanceOf(yield* Effect.flip(waiting), AccountWait);
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual((yield* waiting).accountId, MAIN_ACCOUNT_ID);
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a pin holds the thread but never breaks the BRC or Chrome rules", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const brc = yield* router.addTokenAccount({ label: "BRC", reservedFor: "brc", token: "c" });
      const other = yield* router.addTokenAccount({
        label: "Other",
        reservedFor: null,
        token: "o",
      });
      assert.strictEqual(
        (yield* router.placeThread({ threadId: "brc", needs: needs("BRC-7") })).accountId,
        brc.id,
      );
      yield* router.setPin("brc", other.id);
      assert.instanceOf(
        yield* router.placeThread({ threadId: "brc", needs: needs("BRC-7") }).pipe(Effect.flip),
        AccountRefused,
      );
      yield* router.setPin("main", other.id);
      assert.instanceOf(
        yield* router
          .placeThread({ threadId: "main", needs: needs("INVR-1", true) })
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
        (yield* router.placeThread({ threadId: "pinned", needs: needs("INVR-1") })).accountId,
        other.id,
      );
      const plan = yield* router.settleTurn({
        threadId: "pinned",
        needs: needs("INVR-1"),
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
        (yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") })).accountId,
        gone.id,
      );
      yield* router.setPin("t2", gone.id);
      yield* router.removeAccount(gone.id);
      assert.isFalse(keychain.items.has(`harness-account-${gone.id}`));
      assert.instanceOf(
        yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") }).pipe(Effect.flip),
        AccountWait,
      );
      assert.instanceOf(
        yield* router.placeThread({ threadId: "t2", needs: needs("INVR-1") }).pipe(Effect.flip),
        AccountRefused,
      );
      assert.instanceOf(
        yield* router.removeAccount(MAIN_ACCOUNT_ID).pipe(Effect.flip),
        AccountRefused,
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a pinned thread whose account runs dry moves to the roomiest allowed account", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const a = yield* router.addTokenAccount({ label: "A", reservedFor: null, token: "a" });
      const b = yield* router.addTokenAccount({ label: "B", reservedFor: null, token: "b" });
      yield* router.addTokenAccount({ label: "BRC", reservedFor: "BRC", token: "c" });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, full("allowed"));
      yield* router.setPin("t1", a.id);
      const plan = yield* router.settleTurn({
        threadId: "t1",
        needs: needs("INVR-1"),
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
        yield* router.placeThread({ threadId: "t2", needs: needs("INVR-1") }),
        {
          accountId: b.id,
          token: "b",
          needs: needs("INVR-1"),
        },
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a BRC main session uses Chrome only when it is signed into the BRC account", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const claudeJson = `${yield* HostProcess.HomeDirectory}/.claude.json`;
      const signIn = (emailAddress: string) =>
        fs.writeFileString(
          claudeJson,
          JSON.stringify({ oauthAccount: { emailAddress, organizationUuid: "org-x" } }),
        );
      const brc = yield* router.addTokenAccount({ label: "BRC", reservedFor: "BRC", token: "c" });
      yield* router.addTokenAccount({ label: "Spare", reservedFor: null, token: "s" });
      yield* router.setIdentity(brc.id, { email: "dev@brc.example", organizationId: null });

      yield* signIn("owner@example.com");
      const refused = yield* router
        .placeThread({ threadId: "main-1", needs: needs("BRC-9", true) })
        .pipe(Effect.flip);
      assert.instanceOf(refused, AccountRefused);
      assert.include(refused.message, "Sign Claude in Chrome into the BRC account");

      yield* signIn("dev@brc.example");
      assert.deepStrictEqual(
        yield* router.placeThread({ threadId: "main-1", needs: needs("BRC-9", true) }),
        { accountId: MAIN_ACCOUNT_ID, token: null, needs: needs("BRC-9", true) },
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
      const placement = yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") });
      assert.deepStrictEqual(placement, {
        accountId: MAIN_ACCOUNT_ID,
        token: null,
        needs: needs("INVR-1"),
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
      const brc = yield* router.addTokenAccount({ label: "BRC", reservedFor: "BRC", token: "c" });
      yield* router.addTokenAccount({ label: "Spare", reservedFor: null, token: "s" });
      yield* router.placeThread({ threadId: "coordinator", needs: needs("BRC-7") });
      const unit = yield* router.placeThread({
        threadId: "unit",
        needs: needs(null),
        parents: [null, "coordinator"],
      });
      assert.deepStrictEqual(unit, { accountId: brc.id, token: "c", needs: needs("BRC-7") });
      // A grandchild finds it through the unit's own placement.
      assert.strictEqual(
        (yield* router.placeThread({
          threadId: "grandchild",
          needs: needs(null),
          parents: ["unit"],
        })).accountId,
        brc.id,
      );
      assert.deepStrictEqual(yield* router.resolveNeeds("unit", needs(null)), needs("BRC-7"));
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
        yield* router.resolveNeeds("owned", needs("INVR-1", true)),
        needs("INVR-1", true),
      );
      assert.deepStrictEqual(
        yield* router.resolveNeeds("night", needs("INVR-1", true)),
        needs("INVR-1"),
      );
      const placement = yield* router.placeThread({
        threadId: "night",
        needs: needs("INVR-1", true),
      });
      assert.deepStrictEqual(placement, {
        accountId: spare.id,
        token: "s",
        needs: needs("INVR-1"),
      });
      // An attended main session with the same needs still keeps to Chrome.
      assert.instanceOf(
        yield* router
          .placeThread({ threadId: "day", needs: needs("INVR-1", true) })
          .pipe(Effect.flip),
        AccountWait,
      );
    }).pipe(Effect.provide(testLayer(keychain)));
  });

  it.effect("a wait chooses under the BRC reservation and survives a restart", () => {
    const keychain = fakeKeychain();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const brc = yield* router.addTokenAccount({ label: "BRC", reservedFor: "BRC", token: "c" });
      yield* router.setIdentity(brc.id, { email: "dev@brc.example", organizationId: null });
      yield* fs.writeFileString(
        `${yield* HostProcess.HomeDirectory}/.claude.json`,
        JSON.stringify({ oauthAccount: { emailAddress: "owner@example.com" } }),
      );
      // Main is signed in as someone else, so a BRC Chrome session has nowhere to go.
      assert.strictEqual((yield* router.chooseFor(needs("BRC-1", true)))._tag, "NoEligibleAccount");
      assert.deepStrictEqual(yield* router.chooseFor(needs("INVR-1", true)), {
        _tag: "Account",
        id: MAIN_ACCOUNT_ID,
      });
      yield* router.setWaiting("t1", needs("INVR-1", true));
      assert.deepStrictEqual(yield* router.waits(), { t1: needs("INVR-1", true) });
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
      yield* first.setWaiting("t1", needs("INVR-1", true));
      yield* first.markUnattended("night");
      const stored = JSON.parse(yield* fs.readFileString(file)) as Record<string, unknown>;
      assert.deepStrictEqual(stored.waits, { t1: { ticketCode: "INVR-1", chrome: true } });
      assert.deepStrictEqual(stored.unattended, ["night"]);
      // A new router over the same file: the server after a restart.
      const second = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      assert.deepStrictEqual(yield* second.waits(), { t1: needs("INVR-1", true) });
      assert.deepStrictEqual(
        yield* second.resolveNeeds("night", needs("INVR-1", true)),
        needs("INVR-1"),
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
            limited: { ticketCode: "INVR-1", chrome: true },
            // On 2026-12-22: a wait for Claude, before waits for an account named their run too.
            offline: { ticketCode: null, chrome: false, cut: { runId: "run-1", tries: 2 } },
          },
        }),
      );
      const router = yield* Effect.provide(AccountRouter, Layer.fresh(accountRouterLayer));
      assert.deepStrictEqual(yield* router.waits(), {
        limited: { ticketCode: "INVR-1", chrome: true },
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
      yield* router.placeThread({ threadId: "t1", needs: needs("INVR-1") });
      yield* router.setPin("t1", MAIN_ACCOUNT_ID);
      yield* router.markUnattended("t1");
      yield* router.setWaiting("t1", needs("INVR-1"));
      yield* router.dropThread("t1");
      assert.deepStrictEqual(yield* router.placements(), {});
      assert.deepStrictEqual(yield* router.waits(), {});
      assert.deepStrictEqual(
        yield* router.resolveNeeds("t1", needs("INVR-1", true)),
        needs("INVR-1", true),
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
      const own = `${yield* HostProcess.HomeDirectory}/.zshrc`;
      assert.include(zshrc, `[ -r '${own}' ] && . '${own}'`);
      assert.notInclude(zshrc, "INVOYER_API_TOKEN");
      for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "HARNESS_PROOF_TOKEN"]) {
        assert.include(zshrc, key);
        assert.include(yield* fs.readFileString(router.agentShell.envFile), key);
      }
    }).pipe(Effect.provide(testLayer(keychain)));
  });
});
