import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { CLIENT_GUARDED_RPC_SCOPES } from "@t3tools/contracts/clientRpcPermissions";
import {
  HARNESS_ACCOUNT_RPC_SCOPES,
  HARNESS_ACCOUNT_WS_METHODS,
  type HarnessAccountError,
  HarnessAccountRpcs,
} from "@t3tools/contracts/harnessAccounts";
import {
  HARNESS_SESSIONS_WS_METHODS,
  HarnessSessionsRpcs,
} from "@t3tools/contracts/harnessSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as RpcTest from "effect/rpc/RpcTest";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { harnessSessionsRpcHandlers } from "../sessions/rpcHandlers.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import { UnitMerges } from "../units/UnitMerges.ts";
import { AccountLogins } from "./AccountLogins.ts";
import { accountLoginsLayerTest, SIGN_IN_URL } from "./AccountLogins.testkit.ts";
import { AccountRouter, layer as accountRouterLayer, MAIN_ACCOUNT_ID } from "./AccountRouter.ts";
import { ensureLinkedHome } from "./linkedHome.ts";
import { EMPTY_METER } from "./meter.ts";
import { OpenAiAccount } from "./OpenAiAccount.ts";
import { codexSignedIn, openAiAccountLayerTest } from "./OpenAiAccount.testkit.ts";
import { harnessAccountRpcHandlers } from "./rpcHandlers.ts";
import { temporaryHome, testHome } from "./testHome.testkit.ts";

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
    // The tests of token accounts reach no login.
    Layer.provide(Layer.succeed(AccountLogins, {} as never)),
    Layer.provide(Layer.succeed(OpenAiAccount, {} as never)),
    Layer.provideMerge(accountRouterLayer),
    Layer.provideMerge(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "harness-accounts-rpc-test-" }),
        Layer.succeed(ProcessRunner.ProcessRunner, fakeKeychain(failStore)),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
      ),
    ),
    Layer.provideMerge(temporaryHome),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("harnessAccounts RPC", () => {
  // `watchLogin` too: its state carries the sign-in link.
  it("every login method needs the owner's scope in both lists", () => {
    for (const name of [
      "addLogin",
      "startLogin",
      "completeLogin",
      "cancelLogin",
      "watchLogin",
      "confirmLogin",
      "startOpenAiSignIn",
      "cancelOpenAiSignIn",
      "watchOpenAiSignIn",
      "signOutOpenAi",
    ] as const) {
      const method = HARNESS_ACCOUNT_WS_METHODS[name];
      assert.strictEqual(method, `harnessAccounts.${name}`);
      assert.strictEqual(HARNESS_ACCOUNT_RPC_SCOPES[method], AuthAccessWriteScope);
      assert.strictEqual(CLIENT_GUARDED_RPC_SCOPES[method], AuthAccessWriteScope);
    }
  });

  it.effect("never sends the token back, in a success or a failure", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const seen: Array<unknown> = [];
      const added = yield* client[HARNESS_ACCOUNT_WS_METHODS.add]({
        label: "DEF",
        reservedFor: "def",
        token: `  ${TOKEN}\n`,
        identity: { email: "owner@example.com", organizationId: null },
      });
      seen.push(added);
      assert.strictEqual(added.reservedFor, "DEF");
      assert.deepStrictEqual(added.identity, { email: "owner@example.com", organizationId: null });
      const listed = yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({});
      seen.push(listed);
      assert.deepStrictEqual(
        listed.accounts.map((account) => account.label),
        ["Main", "DEF"],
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

  // The page shows logins only when the key is there, so every account carries it, null when unknown.
  it.effect("the list says who is signed in and whether Chrome answered, null for tokens", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const home = yield* testHome;
      const signIn = (folder: string, emailAddress: string) =>
        fs.writeFileString(
          `${folder}/.claude.json`,
          JSON.stringify({ oauthAccount: { emailAddress, organizationUuid: "org" } }),
        );
      const shown = client[HARNESS_ACCOUNT_WS_METHODS.list]({}).pipe(
        Effect.map(({ accounts }) =>
          accounts.map((account) => {
            assert.property(account, "signedInAs");
            assert.property(account, "chrome");
            return [account.label, account.signedInAs, account.chrome];
          }),
        ),
      );
      const unused = { state: "unused", at: null } as const;
      assert.deepStrictEqual(yield* shown, [["Main", null, unused]]);

      yield* fs.makeDirectory(`${home}/.claude`);
      yield* fs.writeFileString(`${home}/.claude/settings.json`, "{}");
      yield* signIn(home, "me@main.example");
      yield* signIn(yield* ensureLinkedHome({ home, slug: "def" }), "def@example.com");
      // Not confirmed yet: this is what the owner is asked about.
      yield* router.saveLogin({
        id: "login-def",
        label: "DEF",
        kind: "signedIn",
        reservedFor: "DEF",
        identity: null,
        meter: { ...EMPTY_METER, status: "needsSignIn" },
      });
      const token = yield* client[HARNESS_ACCOUNT_WS_METHODS.add]({
        label: "Spare",
        reservedFor: null,
        token: TOKEN,
        identity: { email: "spare@example.com", organizationId: null },
      });
      assert.deepInclude(token, { signedInAs: null, chrome: null });
      yield* router.recordChrome(MAIN_ACCOUNT_ID, "answered");
      assert.deepStrictEqual(yield* shown, [
        ["Main", "me@main.example", { state: "answered", at: 0 }],
        ["Spare", null, null],
        ["DEF", "def@example.com", unused],
      ]);
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false))),
  );

  const sessionsOver = <A, E, R>(accounts: Layer.Layer<A, E, R>) =>
    harnessSessionsRpcHandlers.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(NextSteps, {} as never),
          Layer.succeed(UnitBoard, {} as never),
          Layer.succeed(UnitMerges, {} as never),
          Layer.succeed(ThreadManagementService, {} as never),
        ),
      ),
      Layer.provideMerge(accounts),
    );

  it.effect("the opened page reads the limits first; the list it keeps fetching does not", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const router = yield* AccountRouter;
      let asked = 0;
      yield* router.readLimitsWith(() =>
        Effect.sync(() => {
          asked++;
          return { five_hour: { utilization: 42, resets_at: "2096-10-02T07:06:40.000Z" } };
        }),
      );
      yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({});
      assert.strictEqual(asked, 0);
      const opened = yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({ measure: true });
      assert.strictEqual(opened.accounts[0]?.meter.fiveHour?.utilization, 0.42);
      assert.strictEqual(asked, 1);
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false))),
  );

  it.effect("the card and the sessions list show how an account counts now", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const sessions = yield* RpcTest.makeClient(HarnessSessionsRpcs);
      const router = yield* AccountRouter;
      const shown = Effect.gen(function* () {
        const card = (yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({})).accounts[0];
        const row = (yield* sessions[HARNESS_SESSIONS_WS_METHODS.accounts]({})).accounts[0];
        assert.strictEqual(row?.status, card?.meter.status);
        return [card?.meter.status, card?.meter.fiveHour?.utilization, row?.fill];
      });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.99,
        resetsAt: 100,
      });
      assert.deepStrictEqual(yield* shown, ["low", 0.99, 0.99]);
      yield* TestClock.adjust("100 seconds");
      assert.deepStrictEqual(yield* shown, ["usable", 0, 0]);
    }).pipe(Effect.scoped, Effect.provide(sessionsOver(clientLayer(false)))),
  );

  const withOpenAi = (session: typeof OWNER | typeof READER = OWNER) =>
    harnessAccountRpcHandlers(session).pipe(
      Layer.provide(Layer.succeed(AccountLogins, {} as never)),
      Layer.provideMerge(accountRouterLayer),
      Layer.provideMerge(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "harness-openai-rpc-test-" }),
          Layer.succeed(ProcessRunner.ProcessRunner, fakeKeychain(false)),
        ),
      ),
      Layer.provideMerge(openAiAccountLayerTest()),
    );

  // It has room while Main has none: whatever counts or picks accounts would go for it.
  it.live("no meter counts the OpenAI account and no chat moves to it", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const sessions = yield* RpcTest.makeClient(HarnessSessionsRpcs);
      const router = yield* AccountRouter;
      yield* codexSignedIn("chatgpt");
      assert.strictEqual((yield* client[HARNESS_ACCOUNT_WS_METHODS.openAi]({})).state, "signedIn");
      yield* router.placeThread({ threadId: "t1", needs: { ticketCode: "ABC-1", chrome: false } });
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "rejected",
        rateLimitType: "five_hour",
        utilization: 1,
        resetsAt: 4_000_000_000,
      });
      const moved = yield* Effect.result(
        router.placeThread({ threadId: "t1", needs: { ticketCode: "ABC-1", chrome: false } }),
      );
      if (moved._tag === "Success") assert.strictEqual(moved.success.accountId, MAIN_ACCOUNT_ID);
      const page = yield* client[HARNESS_ACCOUNT_WS_METHODS.list]({});
      const meter = yield* sessions[HARNESS_SESSIONS_WS_METHODS.accounts]({});
      for (const accounts of [page.accounts, meter.accounts, yield* router.list()]) {
        assert.deepStrictEqual(
          accounts.map(({ id }) => id),
          [MAIN_ACCOUNT_ID],
        );
      }
    }).pipe(Effect.scoped, Effect.provide(sessionsOver(withOpenAi()))),
  );

  it.live("another device sees the OpenAI account, and only the owner changes its sign-in", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      yield* codexSignedIn("chatgpt");
      const seen = client[HARNESS_ACCOUNT_WS_METHODS.openAi]({});
      assert.strictEqual((yield* seen).state, "signedIn");
      for (const attempt of [
        client[HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn]({ callbackMode: "client" }),
        client[HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn]({ flowId: "flow" }),
        client[HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn]({}).pipe(Stream.runHead),
        client[HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi]({}),
      ]) {
        const { detail } = yield* Effect.flip(attempt);
        assert.strictEqual(detail, "Only the owner's paired device can send this.");
      }
      assert.strictEqual((yield* seen).state, "signedIn");
    }).pipe(Effect.scoped, Effect.provide(withOpenAi(READER))),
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

  const withLogins = (session: typeof OWNER | typeof READER = OWNER) =>
    harnessAccountRpcHandlers(session).pipe(
      Layer.provide(Layer.succeed(OpenAiAccount, {} as never)),
      Layer.provideMerge(accountLoginsLayerTest(recordingEngine())),
    );
  const M = HARNESS_ACCOUNT_WS_METHODS;
  const login = { accountId: "login-def" };

  const breakStore = Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(`${stateDir}/harness-accounts.json`, "{ broken");
  });
  /** The page shows an error's detail alone, so it must make sense without a word around it. */
  const assertSentences = Effect.fn(function* (
    tries: Readonly<Record<string, Effect.Effect<unknown, HarnessAccountError>>>,
  ) {
    for (const [what, attempt] of Object.entries(tries)) {
      const detail = yield* Effect.match(attempt, {
        onSuccess: () => "not refused",
        onFailure: (error) => error.detail,
      });
      assert.match(detail, /^([A-Z]|\S+@\S+ ).*\.$/, what);
      assert.notMatch(detail, /failed: |No account may run|\/|\.\.$/, what);
    }
  });

  it.effect("every refusal of an account method is a sentence of its own", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const account = { reservedFor: null, identity: null };
      const main = { accountId: MAIN_ACCOUNT_ID };
      const pin = client[M.pin]({ threadId: "t1", accountId: "gone" });
      yield* assertSentences({
        "no token": client[M.add]({ ...account, label: "A", token: " " }),
        "no name": client[M.add]({ ...account, label: " ", token: TOKEN }),
        "remove Main": client[M.remove](main),
        "pin to nothing": pin,
        "sign in nothing": client[M.markSignedIn]({ accountId: "gone" }),
      });
      assert.strictEqual(
        (yield* Effect.flip(client[M.remove](main))).detail,
        "Main cannot be removed.",
      );
      assert.strictEqual((yield* Effect.flip(pin)).detail, "That account is gone.");
      yield* breakStore;
      yield* assertSentences({
        list: client[M.list]({}),
        add: client[M.add]({ ...account, label: "A", token: TOKEN }),
        remove: client[M.remove](main),
        setIdentity: client[M.setIdentity]({ ...main, identity: null }),
        pin: client[M.pin]({ threadId: "t1", accountId: null }),
        markSignedIn: client[M.markSignedIn](main),
      });
      assert.strictEqual((yield* Effect.flip(client[M.list]({}))).reason, "store");
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false))),
  );

  it.effect("an identity that cannot be set is refused, not answered as done", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const router = yield* AccountRouter;
      yield* router.saveLogin({
        id: login.accountId,
        label: "DEF",
        kind: "signedIn",
        reservedFor: "DEF",
        identity: { email: "def@example.com", organizationId: "org" },
        meter: EMPTY_METER,
      });
      const token = yield* client[M.add]({
        label: "Spare",
        reservedFor: null,
        token: TOKEN,
        identity: null,
      });
      const before = yield* router.list();
      const identity = { email: "other@example.com", organizationId: null };
      const set = (accountId: string) => client[M.setIdentity]({ accountId, identity });
      for (const [accountId, detail] of [
        ["gone", "That account is gone."],
        [login.accountId, "The DEF login is confirmed by signing it in, not by typing who it is."],
        [MAIN_ACCOUNT_ID, "Main is whoever it is signed in as, so there is nothing to type here."],
      ] as const) {
        assert.deepInclude(yield* Effect.flip(set(accountId)), { reason: "refused", detail });
      }
      assert.deepStrictEqual(yield* router.list(), before);
      yield* set(token.id);
      assert.deepStrictEqual(
        (yield* router.list()).find(({ id }) => id === token.id)?.identity,
        identity,
      );
    }).pipe(Effect.scoped, Effect.provide(clientLayer(false))),
  );

  it.effect("a Keychain refusal is a sentence too", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const input = { label: "A", reservedFor: null, token: TOKEN, identity: null };
      yield* assertSentences({ add: client[M.add](input) });
    }).pipe(Effect.scoped, Effect.provide(clientLayer(true))),
  );

  it.effect("every refusal of a login method is a sentence of its own", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const flow = { ...login, flowId: "flow-1" };
      const all = {
        start: client[M.startLogin]({ ...login, callbackMode: "client" }),
        complete: client[M.completeLogin]({ ...flow, callbackUrl: "code" }),
        cancel: client[M.cancelLogin](flow),
        watch: client[M.watchLogin](login).pipe(Stream.runHead),
        confirm: client[M.confirmLogin]({ ...login, email: "def@example.com" }),
      };
      const add = (label: string, reservedFor: string | null = null) =>
        client[M.addLogin]({ label, reservedFor });
      yield* assertSentences(all);
      yield* add("DEF");
      yield* assertSentences({
        "odd name": add("../x"),
        "odd prefix": add("Work", "B"),
        "taken name": add("DEF"),
        "no such sign-in": all.complete,
        "nothing to cancel": all.cancel,
        "not signed in": all.confirm,
      });
      yield* breakStore;
      yield* assertSentences({ ...all, add: add("Work"), remove: client[M.remove](login) });
    }).pipe(Effect.scoped, Effect.provide(withLogins())),
  );

  it.effect("only the owner's device adds, signs in, confirms or removes a login", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const logins = yield* AccountLogins;
      yield* logins.add({ label: "DEF", reservedFor: "DEF" });
      const flow = { ...login, flowId: "flow-1" };
      const tries = {
        add: client[M.addLogin]({ label: "Other", reservedFor: null }),
        start: client[M.startLogin]({ ...login, callbackMode: "client" }),
        complete: client[M.completeLogin]({ ...flow, callbackUrl: "code" }),
        cancel: client[M.cancelLogin](flow),
        watch: client[M.watchLogin](login).pipe(Stream.runHead),
        confirm: client[M.confirmLogin]({ ...login, email: "def@example.com" }),
        remove: client[M.remove](login),
      };
      const answers = yield* Effect.all(
        Object.fromEntries(
          Object.entries(tries).map(([what, attempt]) => [
            what,
            Effect.match(attempt, { onSuccess: () => "done", onFailure: (error) => error.message }),
          ]),
        ),
      );
      for (const [what, answer] of Object.entries(answers)) {
        assert.include(answer, "Only the owner's paired device can send this.", what);
      }
      const { accounts } = yield* client[M.list]({});
      assert.deepStrictEqual(
        accounts.map(({ id }) => id),
        [MAIN_ACCOUNT_ID, login.accountId],
      );
    }).pipe(Effect.scoped, Effect.provide(withLogins(READER))),
  );

  it.live("a login is added, signed in, confirmed and removed; nothing secret comes back", () => {
    const code = "SENTINEL-one-time-code";
    const spans: Array<{ readonly name: string; readonly attributes: unknown }> = [];
    const logs: Array<unknown> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          end(endTime, exit);
          // As the trace files do: what a span was given, and its failure, never its result.
          const failure = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : null;
          spans.push({
            name: span.name,
            attributes: [Object.fromEntries(span.attributes), failure],
          });
        };
        return span;
      },
    });
    const told: Array<unknown> = [];
    const tell = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tap((value) => Effect.sync(() => void told.push(value))),
        Effect.tapError((error) => Effect.sync(() => void told.push(error))),
      );
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAccountRpcs);
      const state = (phases: ReadonlyArray<string>) =>
        client[M.watchLogin](login).pipe(
          Stream.filter(({ phase }) => phases.includes(phase)),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          tell,
        );
      const signIn = Effect.fn(function* (callbackUrl: string) {
        yield* tell(client[M.startLogin]({ ...login, callbackMode: "client" }));
        const { flowId, authorizationUrl } = yield* state(["waiting"]);
        assert.strictEqual(authorizationUrl, SIGN_IN_URL);
        assert.deepInclude(yield* first, { phase: "waiting", flowId, authorizationUrl });
        yield* tell(client[M.completeLogin]({ ...login, flowId: flowId!, callbackUrl }));
        return (yield* state(["succeeded", "failed"])).phase;
      });

      const seen = { ...login, email: "def@example.com" };
      const first = client[M.watchLogin](login).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      const added = yield* tell(client[M.addLogin]({ label: "DEF", reservedFor: "DEF" }));
      // Whoever starts to watch hears at once how it stands, not only what changes next.
      assert.deepInclude(yield* first, { phase: "idle", flowId: null });
      assert.deepInclude(added, { signedInAs: null, chrome: { state: "unused", at: null } });
      const taken = yield* tell(
        client[M.addLogin]({ label: "DEF", reservedFor: null }).pipe(Effect.flip),
      );
      assert.deepInclude(taken, {
        reason: "refused",
        detail: "There is already a login with this name.",
      });
      // A code Claude Code refuses is not repeated anywhere either.
      assert.strictEqual(yield* signIn(code), "failed");
      yield* tell(client[M.confirmLogin](seen).pipe(Effect.flip));
      assert.strictEqual(yield* signIn("def@example.com"), "succeeded");
      const swapped = yield* tell(
        client[M.confirmLogin]({ ...login, email: "me@main.example" }).pipe(Effect.flip),
      );
      assert.deepInclude(swapped, {
        reason: "refused",
        detail:
          "Now def@example.com is signed in, not me@main.example. Check it and confirm again.",
      });
      const confirmed = yield* tell(client[M.confirmLogin](seen));
      // What it answers is what is stored.
      assert.deepStrictEqual((yield* client[M.list]({})).accounts[1], confirmed);
      assert.deepInclude(confirmed, {
        signedInAs: "def@example.com",
        identity: { email: "def@example.com", organizationId: "org-1" },
      });
      // A folder that cannot be made or removed is named to nobody, by its path.
      const fs = yield* FileSystem.FileSystem;
      const root = `${yield* testHome}/.claude-logins`;
      yield* fs.chmod(root, 0o500);
      yield* tell(client[M.addLogin]({ label: "Other", reservedFor: null }).pipe(Effect.flip));
      const stuck = yield* tell(client[M.remove](login).pipe(Effect.flip));
      assert.include(stuck.message, "its folder could not be removed");
      yield* fs.chmod(root, 0o700);
      yield* tell(client[M.remove](login));
      const { accounts } = yield* tell(client[M.list]({}));
      assert.deepStrictEqual(
        accounts.map(({ id }) => id),
        [MAIN_ACCOUNT_ID],
      );

      // The recorders see these calls at all, or their silence would prove nothing.
      assert.include(
        spans.map(({ name }) => name),
        "AccountLogins.complete",
      );
      yield* Effect.logWarning("control");
      assert.include(JSON.stringify(logs), "control");
      for (const seen of [told, spans, logs]) assert.notInclude(JSON.stringify(seen), "SENTINEL");
      for (const seen of [told, spans, logs]) {
        assert.notInclude(JSON.stringify(seen), ".claude-logins");
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(withLogins()),
      Effect.withTracer(tracer),
      Effect.provide(Logger.layer([Logger.make((entry) => logs.push(entry.message))])),
    );
  });
});
