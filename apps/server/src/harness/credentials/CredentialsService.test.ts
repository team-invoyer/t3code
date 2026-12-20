import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../../processRunner.ts";
import * as CredentialsService from "./CredentialsService.ts";
import * as ExtensionBridge from "./extensionBridge.ts";

const VAULT = "harnessvault0000000000000a";
const OTHER_VAULT = "othervault0000000000000000";
const OP = "/opt/homebrew/bin/op";
const SENTINEL = "SENTINEL-pw-7f3a9c";
const SENTINEL_TOTP = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

interface FakeItem {
  readonly id: string;
  readonly title: string;
  readonly urls: ReadonlyArray<string>;
  readonly vault?: string;
  readonly password?: string;
  readonly totp?: string;
}

const item = (n: number, title: string, url: string, extra: Partial<FakeItem> = {}): FakeItem => ({
  id: `item${String(n).padStart(22, "0")}`,
  title,
  urls: [url],
  password: SENTINEL,
  ...extra,
});

/** A fake `op`: answers from `vault`, or fails every call with `failure` (exit 1 + stderr). */
function fakeOp(options: { vault: FakeItem[]; failure?: string; getVault?: string }) {
  const calls: Array<{ command: string; args: ReadonlyArray<string>; shell: unknown }> = [];
  const ok = (stdout: string) => ({
    stdout,
    stderr: "",
    code: 0 as ProcessRunner.ProcessRunOutput["code"],
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  });
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        calls.push({ command: input.command, args: input.args, shell: input.shell });
        const [verb, sub, id] = input.args;
        if (verb === "signout") return ok("");
        if (options.failure !== undefined) {
          return {
            ...ok(""),
            code: 1 as ProcessRunner.ProcessRunOutput["code"],
            stderr: `[ERROR] ${options.failure} ${SENTINEL}`,
          };
        }
        if (verb === "item" && sub === "list") {
          return ok(
            JSON.stringify(
              options.vault.map((entry) => ({
                id: entry.id,
                title: entry.title,
                vault: { id: entry.vault ?? VAULT },
              })),
            ),
          );
        }
        const entry = options.vault.find((candidate) => candidate.id === id)!;
        return ok(
          JSON.stringify({
            id: entry.id,
            title: entry.title,
            vault: { id: options.getVault ?? entry.vault ?? VAULT, name: "Harness" },
            urls: entry.urls.map((href) => ({ href })),
            fields: [
              { type: "STRING", purpose: "USERNAME", value: "owner@example.test" },
              { type: "CONCEALED", purpose: "PASSWORD", value: entry.password },
              ...(entry.totp === undefined ? [] : [{ type: "OTP", value: entry.totp }]),
            ],
          }),
        );
      }),
  });
  return { calls, runner };
}

function fakeBridge(reply: ExtensionBridge.FillReply = { status: "filled", filled: ["password"] }) {
  const requests: ExtensionBridge.FillRequest[] = [];
  const bridge = ExtensionBridge.ExtensionBridge.of({
    send: (request) => Effect.sync(() => (requests.push(request), reply)),
    mirror: () => Effect.succeed(false),
    onMirror: () => Effect.void,
  });
  return { requests, bridge };
}

const logs: string[] = [];
const captureLogs = Logger.layer([
  Logger.make(({ message, fiber }) =>
    logs.push(JSON.stringify([message, fiber.getRef(References.CurrentLogAnnotations)])),
  ),
]);

const setup = (
  op: ReturnType<typeof fakeOp>,
  bridge = fakeBridge(),
  config: Partial<CredentialsService.CredentialsConfig> = {},
) =>
  CredentialsService.make({ opPath: OP, vaultId: VAULT, ...config }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ProcessRunner.ProcessRunner, op.runner),
        Layer.succeed(ExtensionBridge.ExtensionBridge, bridge.bridge),
      ),
    ),
  );

const fill = (siteUrl: string, itemHint?: string) => ({ tabId: 7, siteUrl, itemHint });

/** Nothing a client, a thread or a log can see may carry a value. */
const assertClean = (...seen: unknown[]) => {
  const text = JSON.stringify(seen) + logs.join("\n");
  assert.notInclude(text, SENTINEL);
  assert.notInclude(text, SENTINEL_TOTP);
  assert.notInclude(text, "owner@example.test");
};

describe("CredentialsService", () => {
  it.effect("cold fill loads the vault once, fills, and returns no value", () =>
    Effect.gen(function* () {
      logs.length = 0;
      const op = fakeOp({
        vault: [item(1, "Local shop", "http://shop.test", { totp: SENTINEL_TOTP })],
      });
      const bridge = fakeBridge({ status: "filled", filled: ["username", "password", "otp"] });
      const service = yield* setup(op, bridge);

      const first = yield* service.fillSignIn(fill("http://shop.test/admin/login"));
      const second = yield* service.fillSignIn(fill("http://shop.test/admin/login"));

      assert.deepStrictEqual(first, {
        status: "filled",
        itemTitle: "Local shop",
        filledFields: ["username", "password", "otp"],
      });
      assert.deepStrictEqual(second, first);
      // list + get + signout for the first fill, nothing for the warm one.
      assert.deepStrictEqual(
        op.calls.map((call) => call.args.slice(0, 2)),
        [["item", "list"], ["item", "get"], ["signout"]],
      );
      for (const call of op.calls) {
        assert.strictEqual(call.command, OP);
        assert.isUndefined(call.shell);
        if (call.args[0] === "item") {
          assert.strictEqual(call.args[call.args.indexOf("--vault") + 1], VAULT);
        }
      }
      // The value does reach the extension, and only there.
      const sent = bridge.requests[0]!;
      assert.strictEqual(sent.expectedOrigin, "http://shop.test");
      assert.strictEqual(Redacted.value(sent.fields[1]!.value), SENTINEL);
      assert.match(Redacted.value(sent.fields[2]!.value), /^\d{6}$/);
      assertClean(first, second, yield* service.status());
      assert.isTrue(logs.some((line) => line.includes("Local shop")));
    }).pipe(Effect.provide(captureLogs)),
  );

  it.effect("expires after 24 hours and on Lock, then asks op again", () =>
    Effect.gen(function* () {
      const op = fakeOp({ vault: [item(1, "Shop", "http://shop.test")] });
      const service = yield* setup(op);
      assert.isNull((yield* service.status()).unlockedUntil);

      yield* service.fillSignIn(fill("http://shop.test/"));
      assert.strictEqual((yield* service.status()).unlockedUntil, "1970-01-02T00:00:00.000Z");
      yield* TestClock.adjust("24 hours");
      assert.isNull((yield* service.status()).unlockedUntil);
      assert.include(yield* service.scrub(`x ${SENTINEL}`), SENTINEL, "values dropped");

      yield* service.fillSignIn(fill("http://shop.test/"));
      assert.isNotNull((yield* service.status()).unlockedUntil);
      assert.isNull((yield* service.lock()).unlockedUntil);
      yield* service.fillSignIn(fill("http://shop.test/"));

      assert.strictEqual(op.calls.filter((call) => call.args[1] === "list").length, 3);
    }),
  );

  it.effect("wipes the cache when the op path or vault changes in settings", () =>
    Effect.gen(function* () {
      const op = fakeOp({
        vault: [
          item(1, "Shop", "http://shop.test"),
          item(2, "Other shop", "http://shop.test", { vault: OTHER_VAULT }),
        ],
      });
      let current: CredentialsService.CredentialsConfig = { opPath: OP, vaultId: VAULT };
      const service = yield* CredentialsService.make(Effect.sync(() => current)).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ProcessRunner.ProcessRunner, op.runner),
            Layer.succeed(ExtensionBridge.ExtensionBridge, fakeBridge().bridge),
          ),
        ),
      );

      assert.propertyVal(yield* service.fillSignIn(fill("http://shop.test/")), "itemTitle", "Shop");
      current = { opPath: OP, vaultId: OTHER_VAULT };
      const after = yield* service.fillSignIn(fill("http://shop.test/"));

      assert.propertyVal(after, "itemTitle", "Other shop");
      assert.deepStrictEqual(
        op.calls
          .filter((call) => call.args[1] === "list")
          .map((call) => call.args[call.args.indexOf("--vault") + 1]),
        [VAULT, OTHER_VAULT],
      );
    }),
  );

  it.effect("matches scheme, host and port, and reloads once on a miss after 5 minutes", () =>
    Effect.gen(function* () {
      const vault = [item(1, "Shop", "http://shop.test:8080")];
      const op = fakeOp({ vault });
      const service = yield* setup(op);

      assert.strictEqual(
        (yield* service.fillSignIn(fill("http://shop.test:8080/"))).status,
        "filled",
      );
      assert.strictEqual(
        (yield* service.fillSignIn(fill("https://shop.test:8080/"))).status,
        "no_match",
      );
      assert.strictEqual((yield* service.fillSignIn(fill("http://shop.test/"))).status, "no_match");
      assert.strictEqual(op.calls.filter((call) => call.args[1] === "list").length, 1);

      vault.push(item(2, "Admin", "https://admin.example.com"));
      yield* TestClock.adjust("6 minutes");
      assert.strictEqual(
        (yield* service.fillSignIn(fill("https://admin.example.com/login"))).status,
        "filled",
      );
      assert.strictEqual(op.calls.filter((call) => call.args[1] === "list").length, 2);
    }),
  );

  it.effect("answers ambiguous with titles, and a hint picks one", () =>
    Effect.gen(function* () {
      const op = fakeOp({
        vault: [
          item(1, "Shop admin", "http://shop.test"),
          item(2, "Shop customer", "http://shop.test", { password: `${SENTINEL}-2` }),
        ],
      });
      const bridge = fakeBridge();
      const service = yield* setup(op, bridge);

      const ambiguous = yield* service.fillSignIn(fill("http://shop.test/"));
      assert.deepStrictEqual(ambiguous, {
        status: "ambiguous",
        candidates: ["Shop admin", "Shop customer"],
      });
      assert.strictEqual(bridge.requests.length, 0);
      const picked = yield* service.fillSignIn(fill("http://shop.test/", "customer"));
      assert.strictEqual(picked.itemTitle, "Shop customer");
      assert.strictEqual(Redacted.value(bridge.requests[0]!.fields[1]!.value), `${SENTINEL}-2`);
      assertClean(ambiguous, picked);
    }),
  );

  it.effect("passes the extension's refusal through as a status", () =>
    Effect.gen(function* () {
      const op = fakeOp({ vault: [item(1, "Shop", "http://shop.test")] });
      for (const status of [
        "origin_mismatch",
        "field_not_found",
        "extension_unavailable",
      ] as const) {
        const service = yield* setup(op, fakeBridge({ status }));
        const result = yield* service.fillSignIn(fill("http://shop.test/"));
        assert.deepStrictEqual(result, { status, itemTitle: "Shop" });
      }
    }),
  );

  it.effect("refuses items from any other vault and a malformed vault id", () =>
    Effect.gen(function* () {
      const listedElsewhere = fakeOp({
        vault: [item(1, "Elsewhere", "http://shop.test", { vault: OTHER_VAULT })],
      });
      const one = yield* setup(listedElsewhere);
      assert.strictEqual((yield* one.fillSignIn(fill("http://shop.test/"))).status, "no_match");
      assert.isFalse(listedElsewhere.calls.some((call) => call.args[1] === "get"));

      const answeredElsewhere = fakeOp({
        vault: [item(1, "Shop", "http://shop.test")],
        getVault: OTHER_VAULT,
      });
      const two = yield* setup(answeredElsewhere);
      assert.strictEqual((yield* two.fillSignIn(fill("http://shop.test/"))).status, "no_match");

      const badConfig = fakeOp({ vault: [] });
      const three = yield* setup(badConfig, fakeBridge(), { vaultId: "Harness --reveal" });
      assert.strictEqual((yield* three.fillSignIn(fill("http://shop.test/"))).status, "op_error");
      assert.isTrue(badConfig.calls.every((call) => call.args[0] === "signout"));

      // Not set up in settings yet: op is never asked.
      const unset = fakeOp({ vault: [] });
      const four = yield* setup(unset, fakeBridge(), { opPath: "", vaultId: "" });
      assert.strictEqual(
        (yield* four.fillSignIn(fill("http://shop.test/"))).status,
        "op_unavailable",
      );
      assert.lengthOf(unset.calls, 0);
    }),
  );

  it.effect("maps op failures to status words and keeps the cache cold", () =>
    Effect.gen(function* () {
      logs.length = 0;
      const cases = [
        ["authorization prompt dismissed, please try again", "touch_id_refused"],
        ["couldn't connect to the 1Password desktop app", "op_unavailable"],
        ["1Password app is locked", "op_unavailable"],
        ["You are not currently signed in", "op_unavailable"],
        ["something unexpected", "op_error"],
      ] as const;
      for (const [stderr, status] of cases) {
        const service = yield* setup(fakeOp({ vault: [], failure: stderr }));
        const result = yield* service.fillSignIn(fill("http://shop.test/"));
        assert.deepStrictEqual(result, { status });
        assert.isNull((yield* service.status()).unlockedUntil);
        assertClean(result);
      }

      const missing = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.fail(
            new ProcessRunner.ProcessSpawnError({
              command: input.command,
              argumentCount: input.args.length,
              cause: new Error("ENOENT"),
            }),
          ),
      });
      const service = yield* setup({ calls: [], runner: missing });
      assert.deepStrictEqual(yield* service.fillSignIn(fill("http://shop.test/")), {
        status: "op_unavailable",
      });
    }).pipe(Effect.provide(captureLogs)),
  );

  it.effect("scrubs cached values out of any outgoing text", () =>
    Effect.gen(function* () {
      const op = fakeOp({
        vault: [item(1, `Title ${SENTINEL}`, "http://shop.test", { totp: SENTINEL_TOTP })],
      });
      const service = yield* setup(op);
      const result = yield* service.fillSignIn(fill("http://shop.test/"));
      assert.strictEqual(result.itemTitle, "Title [redacted]");
      assert.strictEqual(
        yield* service.scrub(`error near ${SENTINEL} and ${SENTINEL_TOTP}`),
        "error near [redacted] and [redacted]",
      );
    }),
  );

  it.effect("refuses non-http pages without asking op", () =>
    Effect.gen(function* () {
      const op = fakeOp({ vault: [item(1, "Shop", "http://shop.test")] });
      const service = yield* setup(op);
      const exit = yield* Effect.exit(service.fillSignIn(fill("javascript:alert(1)")));
      assert.deepStrictEqual(exit, Exit.succeed({ status: "no_match" }));
      assert.strictEqual(op.calls.length, 0);
    }),
  );
});
