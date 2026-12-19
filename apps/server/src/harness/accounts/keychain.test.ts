import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../../processRunner.ts";
import { keychainLedgerLayer, GateLedger } from "../gate/HarnessGate.ts";
import { SealLedger } from "../scheduled/sealLedger.ts";
import * as Keychain from "./keychain.ts";

/** A fake `security`: Keychain items by service, and every call it got. */
const fakeKeychain = () => {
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
        return item === undefined ? done(44) : done(0, `${item.value}\n`);
      }
      if (input.args[0] === "delete-generic-password") {
        return items.delete(service) ? done(0) : done(44);
      }
      const line = /-s "([^"]+)" -a "harness"(?: -T "([^"]+)")? -w "((?:[^"\\]|\\.)*)"/.exec(
        input.stdin ?? "",
      );
      if (line === null) return done(1);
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

it.effect("the lock turns on only for a helper whose signature meets the requirement", () =>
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
    const signed = yield* Keychain.resolveKeychainLock("/Apps/helper", "identifier x").pipe(
      withRunner(codesign(0)),
    );
    assert.deepStrictEqual(signed, { command: "/Apps/helper", trustedApp: "/Apps/helper" });
    assert.deepStrictEqual(checks[0], [
      "/usr/bin/codesign",
      "--verify",
      "--strict",
      "-R=identifier x",
      "/Apps/helper",
    ]);
    const unsigned = yield* Keychain.resolveKeychainLock("/Apps/helper", "identifier x").pipe(
      withRunner(codesign(1)),
    );
    assert.isNull(unsigned);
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
