import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { HARNESS_ACCOUNT_WS_METHODS, HarnessAccountRpcs } from "@t3tools/contracts/harnessAccounts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as RpcTest from "effect/rpc/RpcTest";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { AccountRouter, layer as accountRouterLayer, MAIN_ACCOUNT_ID } from "./AccountRouter.ts";
import { harnessAccountRpcHandlers } from "./rpcHandlers.ts";

const TOKEN = "sk-ant-oat01-SENTINEL-never-on-the-wire";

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

/** An in-memory `security`; `failStore` makes the Keychain refuse new items. */
const fakeKeychain = (failStore: boolean) => {
  const items = new Map<string, string>();
  return ProcessRunner.ProcessRunner.of({
    run: (input) => {
      const service = input.args[input.args.indexOf("-s") + 1] ?? "";
      if (input.args[0] === "find-generic-password") {
        const token = items.get(service);
        return token === undefined ? done(44) : done(0, `${token}\n`);
      }
      if (input.args[0] === "delete-generic-password") return done(items.delete(service) ? 0 : 44);
      if (failStore) return done(1);
      const line = /-s "([^"]+)" -a "harness" -w "((?:[^"\\]|\\.)*)"/.exec(input.stdin ?? "");
      if (line === null) return done(1);
      items.set(line[1]!, line[2]!.replace(/\\(.)/g, "$1"));
      return done(0);
    },
  });
};

const OWNER = { sessionId: "owner", scopes: [AuthOrchestrationReadScope, AuthAccessWriteScope] };
const READER = { sessionId: "reader", scopes: [AuthOrchestrationReadScope] };

const clientLayer = (failStore: boolean, session: typeof OWNER | typeof READER = OWNER) =>
  harnessAccountRpcHandlers(session).pipe(
    Layer.provideMerge(accountRouterLayer),
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "harness-accounts-rpc-test-" }),
        Layer.succeed(ProcessRunner.ProcessRunner, fakeKeychain(failStore)),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
        Layer.succeed(HostProcess.HomeDirectory, "/home/owner"),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("harnessAccounts RPC", () => {
  it.effect("never sends the token back, in a success or a failure", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const seen: Array<unknown> = [];
      const added = yield* client[HARNESS_ACCOUNT_WS_METHODS.add]({
        label: "BRC",
        reservedFor: "brc",
        token: `  ${TOKEN}\n`,
        identity: { email: "owner@brc.lt", organizationId: null },
      });
      seen.push(added);
      assert.strictEqual(added.reservedFor, "BRC");
      assert.deepStrictEqual(added.identity, { email: "owner@brc.lt", organizationId: null });
      const listed = yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({});
      seen.push(listed);
      assert.deepStrictEqual(
        listed.accounts.map((account) => account.label),
        ["Main", "BRC"],
      );
      seen.push(
        yield* client[HARNESS_ACCOUNT_WS_METHODS.add]({
          label: "Broken",
          reservedFor: null,
          token: `${TOKEN} second-line`,
          identity: null,
        }).pipe(Effect.flip),
      );
      for (const value of seen) assert.notInclude(JSON.stringify(value), "SENTINEL");
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false))),
  );

  it.effect("a Keychain refusal answers with an error that names no token", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const error = yield* client[HARNESS_ACCOUNT_WS_METHODS.add]({
        label: "Spare",
        reservedFor: null,
        token: TOKEN,
        identity: null,
      }).pipe(Effect.flip);
      assert.strictEqual(error.reason, "keychain");
      assert.notInclude(JSON.stringify({ ...error, message: error.message }), "SENTINEL");
      const listed = yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({});
      assert.deepStrictEqual(
        listed.accounts.map((account) => account.id),
        ["main"],
      );
    }).pipe(Effect.scoped, Effect.provide(clientLayer(true))),
  );

  const statusOfMain = (router: AccountRouter["Service"]) =>
    router
      .list()
      .pipe(
        Effect.map((all) => all.find((account) => account.id === MAIN_ACCOUNT_ID)?.meter.status),
      );

  it.effect("the owner clears a signed-out mark at once", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      yield* router.markNeedsSignIn(MAIN_ACCOUNT_ID);
      yield* client[HARNESS_ACCOUNT_WS_METHODS.markSignedIn]({ accountId: MAIN_ACCOUNT_ID });
      assert.strictEqual(yield* statusOfMain(router), "usable");
      const unknown = yield* client[HARNESS_ACCOUNT_WS_METHODS.markSignedIn]({
        accountId: "nobody",
      }).pipe(Effect.flip);
      assert.strictEqual(unknown.reason, "invalid");
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false))),
  );

  it.effect("a session without access:write cannot clear the mark", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      yield* router.markNeedsSignIn(MAIN_ACCOUNT_ID);
      const refused = yield* client[HARNESS_ACCOUNT_WS_METHODS.markSignedIn]({
        accountId: MAIN_ACCOUNT_ID,
      }).pipe(Effect.flip);
      assert.strictEqual(refused.reason, "refused");
      assert.strictEqual(yield* statusOfMain(router), "needsSignIn");
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false, READER))),
  );
});
