// oxlint-disable-next-line effecttsgo/node-builtin-import -- builds and runs the native helper.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- a scratch folder for the build.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- paths for the build.
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../../processRunner.ts";
import { keychainLedgerLayer, GateLedger } from "../gate/HarnessGate.ts";
import { SealLedger } from "../scheduled/sealLedger.ts";
import * as Keychain from "./keychain.ts";
import { KEYCHAIN_SIGNING } from "./keychainSigning.ts";

const SECURITY = "/usr/bin/security";
const HELPER = "/Users/o/.harness/bin/harness-keychain";
const locked = { command: HELPER, trustedApp: HELPER };

/**
 * A fake `security` and helper: Keychain items by service, and every call they got. An item
 * reads without a dialog only for the program it trusts (`security` for an unlocked one); any
 * other reader gets the helper's "needs a dialog" exit.
 */
const fakeKeychain = (options: { readonly helperAddFails?: boolean } = {}) => {
  const items = new Map<string, { value: string; trusted: string | null }>();
  const calls: Array<{ command: string; args: ReadonlyArray<string>; stdin?: string }> = [];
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
      calls.push({
        command: input.command,
        args: input.args,
        ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
      });
      const service = input.args[input.args.indexOf("-s") + 1] ?? "";
      if (input.args[0] === "find-generic-password") {
        const item = items.get(service);
        if (item === undefined) return done(44);
        const reader = input.command === SECURITY ? null : input.command;
        return item.trusted === reader ? done(0, `${item.value}\n`) : done(51);
      }
      if (input.args[0] === "delete-generic-password") {
        return items.delete(service) ? done(0) : done(44);
      }
      const line = /-s "([^"]+)" -a "harness"(?: -T "([^"]+)")? -w "((?:[^"\\]|\\.)*)"/.exec(
        input.stdin ?? "",
      );
      if (line === null) return done(1);
      if (options.helperAddFails && input.command === HELPER) return done(1);
      const update = (input.stdin ?? "").includes(" -U ");
      if (!update && items.has(line[1]!)) return done(0); // `security -i` hides the duplicate error
      items.set(line[1]!, {
        value: line[3]!.replace(/\\(["\\])/g, "$1"),
        trusted: line[2] ?? null,
      });
      return done(0);
    },
  });
  return { items, calls, runner };
};

const withRunner = (runner: ProcessRunner.ProcessRunner["Service"]) =>
  Effect.provideService(ProcessRunner.ProcessRunner, runner);

it.effect("a locked Keychain item trusts only the signed Harness helper, never every app", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    keychain.items.set("harness-account-a1", { value: "old", trusted: null });
    const lock = {
      command: "/Apps/Harness/harness-keychain",
      trustedApp: "/Apps/Harness/harness-keychain",
    };
    yield* Keychain.storeToken("a1", "new-token").pipe(
      withRunner(keychain.runner),
      Effect.provideService(Keychain.KeychainLock, lock),
    );
    assert.deepStrictEqual(keychain.items.get("harness-account-a1"), {
      value: "new-token",
      trusted: lock.trustedApp,
    });
    for (const call of keychain.calls) {
      assert.strictEqual(call.command, lock.command);
      assert.notInclude([...call.args, call.stdin ?? ""].join(" "), " -A");
    }
  }),
);

it.effect("without a signed helper the Keychain stays on `security` with no trust list", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    yield* Keychain.storeToken("a1", "tok").pipe(withRunner(keychain.runner));
    assert.deepStrictEqual(keychain.items.get("harness-account-a1"), {
      value: "tok",
      trusted: null,
    });
    assert.isTrue(keychain.calls.every((call) => call.command === "/usr/bin/security"));
  }),
);

it.effect("the lock turns on only for a helper signed by the configured team", () =>
  Effect.gen(function* () {
    const checks: Array<ReadonlyArray<string>> = [];
    const codesign = (code: number) =>
      ProcessRunner.ProcessRunner.of({
        run: (input) => {
          checks.push([input.command, ...input.args]);
          return fakeKeychain()
            .runner.run({ command: "", args: ["find-generic-password", "-s", "none"] })
            .pipe(Effect.map((out) => ({ ...out, code: ChildProcessSpawner.ExitCode(code) })));
        },
      });
    const team = { teamId: "ABCDE12345", helperIdentifier: "codes.harness.keychain-helper" };
    const signed = yield* Keychain.resolveKeychainLock(HELPER, team).pipe(withRunner(codesign(0)));
    assert.deepStrictEqual(signed, locked);
    assert.deepStrictEqual(checks[0], [
      "/usr/bin/codesign",
      "--verify",
      "--strict",
      '-R=anchor apple generic and identifier "codes.harness.keychain-helper" and certificate leaf[subject.OU] = "ABCDE12345"',
      HELPER,
    ]);
    assert.isNull(yield* Keychain.resolveKeychainLock(HELPER, team).pipe(withRunner(codesign(1))));
    checks.length = 0;
    assert.isNull(
      yield* Keychain.resolveKeychainLock(HELPER, KEYCHAIN_SIGNING).pipe(withRunner(codesign(0))),
    );
    assert.deepStrictEqual(checks, [], "the placeholder team never even asks codesign");
  }),
);

it.effect("relocking moves old items under the helper once and leaves the rest alone", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    keychain.items.set("harness-account-old", { value: 'tok"1', trusted: null });
    keychain.items.set("harness-account-done", { value: "tok2", trusted: HELPER });
    const relock = Keychain.relockItems(["old", "done", "gone"]).pipe(
      withRunner(keychain.runner),
      Effect.provideService(Keychain.KeychainLock, locked),
    );
    assert.deepStrictEqual(yield* relock, { old: "locked", done: "alreadyLocked", gone: "absent" });
    assert.deepStrictEqual(keychain.items.get("harness-account-old"), {
      value: 'tok"1',
      trusted: HELPER,
    });
    assert.deepStrictEqual(keychain.items.get("harness-account-done"), {
      value: "tok2",
      trusted: HELPER,
    });
    keychain.calls.length = 0;
    assert.deepStrictEqual(yield* relock, {
      old: "alreadyLocked",
      done: "alreadyLocked",
      gone: "absent",
    });
    assert.isTrue(
      keychain.calls.every((call) => call.command === HELPER),
      "a second run only reads",
    );
  }),
);

it.effect("a relock whose locked write fails puts the old item back", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain({ helperAddFails: true });
    keychain.items.set("harness-account-old", { value: "tok1", trusted: null });
    const outcome = yield* Keychain.relockItems(["old"]).pipe(
      withRunner(keychain.runner),
      Effect.provideService(Keychain.KeychainLock, locked),
    );
    assert.deepStrictEqual(outcome, { old: "failed" });
    assert.deepStrictEqual(keychain.items.get("harness-account-old"), {
      value: "tok1",
      trusted: null,
    });
  }),
);

it.effect("relocking without a lock changes nothing", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    keychain.items.set("harness-account-old", { value: "tok1", trusted: null });
    assert.deepStrictEqual(
      yield* Keychain.relockItems(["old"]).pipe(withRunner(keychain.runner)),
      {},
    );
    assert.deepStrictEqual(keychain.calls, []);
  }),
);

it.effect("the gate ledger keeps signed marks and drops tampered or unsigned ones", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    const layer = keychainLedgerLayer.pipe(
      Layer.provide(
        Layer.merge(Layer.succeed(ProcessRunner.ProcessRunner, keychain.runner), NodeCrypto.layer),
      ),
    );
    yield* Effect.gen(function* () {
      const ledger = yield* GateLedger;
      yield* ledger.write("trusted-hosts", { "github.com": "INVR-1", "evil.dev": "INVR-2" });
      assert.deepStrictEqual(yield* ledger.read("trusted-hosts"), {
        "github.com": "INVR-1",
        "evil.dev": "INVR-2",
      });
      assert.match(keychain.items.get("harness-account-ledger-hmac")!.value, /^[0-9a-f]{64}$/);

      const item = keychain.items.get("harness-account-gate-trusted-hosts")!;
      const stored = JSON.parse(item.value) as Record<string, { value: unknown; mac: string }>;
      stored["evil.dev"]!.value = "INVR-9";
      stored["copied"] = { value: "INVR-1", mac: stored["github.com"]!.mac };
      (stored as Record<string, unknown>)["unsigned"] = "INVR-1";
      item.value = JSON.stringify(stored);
      assert.deepStrictEqual(yield* ledger.read("trusted-hosts"), { "github.com": "INVR-1" });

      item.value = JSON.stringify({ "github.com": "INVR-1" });
      assert.deepStrictEqual(yield* ledger.read("trusted-hosts"), {});
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a gate mark signed for one ledger does not count in another", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    const layer = keychainLedgerLayer.pipe(
      Layer.provide(
        Layer.merge(Layer.succeed(ProcessRunner.ProcessRunner, keychain.runner), NodeCrypto.layer),
      ),
    );
    yield* Effect.gen(function* () {
      const ledger = yield* GateLedger;
      yield* ledger.write("trusted-hosts", { "/repo": "seen" });
      keychain.items.set("harness-account-gate-project-settings", {
        ...keychain.items.get("harness-account-gate-trusted-hosts")!,
      });
      assert.deepStrictEqual(yield* ledger.read("project-settings"), {});
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("the seal ledger drops a seal whose signature does not match", () =>
  Effect.gen(function* () {
    const keychain = fakeKeychain();
    const layer = SealLedger.layerKeychain.pipe(
      Layer.provide(
        Layer.merge(Layer.succeed(ProcessRunner.ProcessRunner, keychain.runner), NodeCrypto.layer),
      ),
    );
    yield* Effect.gen(function* () {
      const ledger = yield* SealLedger;
      const seal = { code: "INVR-1", digest: "abc", note: null };
      yield* ledger.write({ t1: seal, t2: { ...seal, digest: "def" } });
      assert.deepStrictEqual(yield* ledger.read, { t1: seal, t2: { ...seal, digest: "def" } });

      const item = keychain.items.get("harness-account-scheduled-seals")!;
      const stored = JSON.parse(item.value) as Record<string, { value: { digest: string } }>;
      stored["t2"]!.value.digest = "forged";
      item.value = JSON.stringify(stored);
      assert.deepStrictEqual(yield* ledger.read, { t1: seal });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.skipIf(!NodeFS.existsSync("/usr/bin/swiftc"))(
  "the real helper refuses a caller that is not the signed Harness server, before any Keychain call",
  () =>
    Effect.sync(() => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "harness-keychain-test-"));
      try {
        const helper = NodePath.join(dir, "harness-keychain");
        const build = NodePath.join(
          import.meta.dirname,
          "../../../native/harness-keychain/build.mjs",
        );
        NodeChildProcess.execFileSync(process.execPath, [build, "--out", helper], {
          stdio: "ignore",
        });
        for (const args of [
          ["find-generic-password", "-s", "harness-account-ledger-hmac", "-a", "harness", "-w"],
          ["-i"],
        ]) {
          const run = NodeChildProcess.spawnSync(helper, args, { input: "", encoding: "utf8" });
          assert.strictEqual(run.status, 77, args.join(" "));
          assert.strictEqual(run.stdout, "");
        }
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }),
);
