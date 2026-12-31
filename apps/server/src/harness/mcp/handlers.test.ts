import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as InvoyerApi from "@t3tools/issue-tracker-invoyer/server/InvoyerApi";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import { HarnessLiveError } from "@t3tools/contracts/harnessLive";
import * as McpSchema from "effect/ai/McpSchema";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as CouncilStore from "../council/CouncilStore.ts";
import * as CredentialsService from "../credentials/CredentialsService.ts";
import * as ExtensionBridge from "../credentials/extensionBridge.ts";
import { TicketCopies, TicketCopiesError } from "../repositories/TicketCopies.ts";
import { LiveRuns } from "../tests/LiveRuns.ts";
import { liveThreadId } from "../tests/liveThread.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import * as TicketService from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { baseLayer, recordingEngine } from "../units/testEngine.testkit.ts";
import * as HarnessCards from "./HarnessCards.ts";
import * as HarnessHandlers from "./handlers.ts";
import { FIELD_CHARS, HarnessToolkit } from "./tools.ts";

const TOKEN = "inv_secret_token_value";
const OWN = ThreadId.make("thread-own");
const CHILD = ThreadId.make("thread-child");
const FREE = ThreadId.make("thread-free");

const TASK = {
  ticket_id: "JKLM-595",
  title: "Resolver on T3",
  internal_stage: 6,
  project: { id: 15, name: "invoyer admin" },
  scope: "S".repeat(FIELD_CHARS + 5),
  internal_description: "<h2>CURRENT STATE</h2><p>NEXT ACTION: merge U3</p>",
};

const VAULT = "harnessvault0000000000000a";
const SENTINEL = "SENTINEL-pw-u22b-4d1e";

interface VaultItem {
  readonly title: string;
  readonly url: string;
}

/** A fake `op` over `items`, every password the sentinel, and a bridge answering `reply`. */
const credentialsLayer = (
  config: CredentialsService.CredentialsConfig,
  items: ReadonlyArray<VaultItem>,
  reply: ExtensionBridge.FillReply = { status: "filled", filled: ["username", "password"] },
) => {
  const ids = items.map((_, index) => `item${String(index).padStart(22, "0")}`);
  const ok = (stdout: string): ProcessRunner.ProcessRunOutput => ({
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
        const [verb, sub, id] = input.args;
        if (verb === "item" && sub === "list") {
          return ok(JSON.stringify(ids.map((itemId) => ({ id: itemId, vault: { id: VAULT } }))));
        }
        if (verb !== "item") return ok("");
        const index = ids.indexOf(id ?? "");
        return ok(
          JSON.stringify({
            id,
            title: items[index]!.title,
            vault: { id: VAULT },
            urls: [{ href: items[index]!.url }],
            fields: [
              { purpose: "USERNAME", value: "owner@example.test" },
              { purpose: "PASSWORD", value: SENTINEL },
            ],
          }),
        );
      }),
  });
  const bridge = ExtensionBridge.ExtensionBridge.of({
    send: () => Effect.succeed(reply),
    mirror: () => Effect.succeed(false),
    onMirror: () => Effect.void,
  });
  return Layer.effect(CredentialsService.CredentialsService, CredentialsService.make(config)).pipe(
    Layer.provide(
      Layer.merge(
        Layer.succeed(ProcessRunner.ProcessRunner, runner),
        Layer.succeed(ExtensionBridge.ExtensionBridge, bridge),
      ),
    ),
  );
};

const unconfigured = credentialsLayer({ opPath: "", vaultId: "" }, []);
const configured = { opPath: "/opt/homebrew/bin/op", vaultId: VAULT };

const logs: Array<string> = [];
const captureLogs = Logger.layer([
  Logger.make(({ message, fiber }) =>
    logs.push(JSON.stringify([message, fiber.getRef(References.CurrentLogAnnotations)])),
  ),
]);

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

const shell = (
  id: ThreadId,
  options: { readonly code?: string; readonly parent?: ThreadId },
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(id),
  title: `Session ${id}`,
  lineage: {
    rootThreadId: options.parent ?? id,
    parentThreadId: options.parent ?? null,
    relationshipToParent: null,
  },
  issues:
    options.code === undefined
      ? []
      : [
          invoyerIssueLink({
            code: options.code,
            projectId: ProjectId.make("project:mcp-test"),
            createdBy: "user",
            linkedAt: "2026-12-19T00:00:00.000Z",
          }),
        ],
});

const LIVE = ThreadId.make(liveThreadId("1", false));
const SHELLS: Record<string, OrchestrationV2ThreadShell> = {
  [OWN]: shell(OWN, { code: "JKLM-595" }),
  [CHILD]: shell(CHILD, { parent: OWN }),
  [FREE]: shell(FREE, {}),
  [LIVE]: shell(LIVE, { code: "JKLM-595" }),
};

const scopeFor = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("harness-environment"),
  requestNamespace: "harness-provider-session",
  thread: {
    threadId,
    providerSessionId: "harness-provider-session",
    providerInstanceId: liveThreadShell(threadId).providerInstanceId,
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
});

/** Invoyer answers reads with TASK (plus `held`) and PUTs with success; every request is kept. */
const putThenRead = (held: Record<string, unknown>) => (seen: Seen) =>
  seen.method === "PUT"
    ? Response.json({ success: true, data: {} })
    : seen.url.endsWith("/api/projects")
      ? Response.json({
          data: [
            { id: 15, name: "invoyer admin" },
            { id: 20, name: "DEF" },
          ],
        })
      : Response.json({ data: { ...TASK, ...held } });

const makeHarness = Effect.fn("makeHarnessToolkit")(function* (
  answer: (seen: Seen) => Response = putThenRead({}),
  credentials: Layer.Layer<CredentialsService.CredentialsService> = unconfigured,
) {
  const requests: Array<Seen> = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : undefined;
      const seen = { method: request.method, url: request.url, body };
      requests.push(seen);
      return Effect.sync(() => HttpClientResponse.fromWeb(request, answer(seen)));
    }),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeedSome({ token: TOKEN, fields: {} }) },
    }),
  );
  const engine = recordingEngine();
  const taken: Array<unknown> = [];
  const finished: Array<unknown> = [];
  const copies = Layer.succeed(TicketCopies, {
    add: Effect.fn("TicketCopies.add")(function* (input) {
      taken.push(input);
      if (input.repository !== "shop") return yield* new TicketCopiesError({ detail: "Not here." });
      return { path: "/t/shop", branch: "feature/T-1", base: "origin/main", notes: ["A note."] };
    }),
    list: () => Effect.succeed(null),
    names: () => Effect.succeed([]),
    tidy: () => Effect.succeed({ removed: false, reasons: [] }),
    ownWorktree: () => Effect.succeed(true),
    archiving: (_threadId, archive) => archive,
    tidiedByCaller: () => Effect.succeed(false),
  });
  const threads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (threadId) => Effect.succeed(SHELLS[threadId] ?? null),
      }),
    ),
  ).pipe(Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "harness-mcp" })));
  const services = Layer.mergeAll(
    threads,
    Layer.effect(TicketService.TicketService, TicketService.make).pipe(
      Layer.provide(InvoyerApi.layer.pipe(Layer.provideMerge(Layer.merge(http, host)))),
    ),
    Layer.succeed(HarnessEngine, engine.engine),
    Layer.merge(HarnessCards.layer, CouncilStore.layer).pipe(
      Layer.provideMerge(Layer.merge(baseLayer("t3-harness-mcp-"), NodeCrypto.layer)),
    ),
    credentials,
    copies,
    Layer.succeed(LiveRuns, {
      start: () => Effect.die("no agent starts a live step"),
      runs: Stream.empty,
      told: () => Effect.void,
      finish: (threadId, result) =>
        threadId === LIVE
          ? Effect.sync(() => void finished.push(result))
          : Effect.fail(
              new HarnessLiveError({
                reason: "not-found",
                detail: "This session has no live step.",
              }),
            ),
    }),
  );
  const context = yield* Layer.build(services);
  const toolkit = yield* HarnessToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(HarnessHandlers.layer)),
    Effect.provideContext(context),
  );
  const call = <Name extends keyof typeof HarnessToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    threadId: ThreadId = OWN,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
      // A refusal comes back as the value the agent reads.
      Effect.catch((error) => Effect.succeed(error as unknown as Record<string, unknown>)),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(threadId)),
      Effect.provideContext(context),
    );
  const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
  const council = yield* CouncilStore.CouncilStore.pipe(Effect.provideContext(context));
  return { call, requests, engine, cards, council, taken, finished };
});

const writes = (requests: ReadonlyArray<Seen>) => requests.filter((seen) => seen.method !== "GET");

describe("Resolver MCP tools", () => {
  it.effect("report_live_step is there for a live step's chat only, and tells its result", () =>
    Effect.gen(function* () {
      const { call, finished } = yield* makeHarness();
      const shows = Context.getOrUndefined(
        HarnessToolkit.tools.report_live_step.annotations,
        McpSchema.EnabledWhen,
      );
      assert.isDefined(shows);
      const isShown = Effect.sync(() => shows!({} as never));
      const to = (threadId: ThreadId) =>
        Effect.provideService(
          isShown,
          McpInvocationContext.McpInvocationContext,
          scopeFor(threadId),
        );
      assert.deepStrictEqual(
        [yield* to(LIVE), yield* to(OWN), yield* isShown],
        [true, false, false],
      );

      const note = "The menu is fine.";
      assert.deepStrictEqual(yield* call("report_live_step", { result: "good", note }, LIVE), {});
      const owed = ["The order page"];
      yield* call("report_live_step", { result: "owed", note, owed, pictures: "11111111" }, LIVE);
      assert.deepStrictEqual(finished, [
        { result: "good", note, owed: [] },
        { result: "owed", note, owed, pictures: "11111111" },
      ]);
      for (const wrong of [
        { result: "owed", note },
        { result: "bad", note, owed },
      ] as const) {
        const refused = yield* call("report_live_step", wrong, LIVE);
        assert.include(refused.message, "`owed` names what still waits");
      }
      const other = yield* call("report_live_step", { result: "good", note });
      assert.include(other.message, "no live step");
      assert.lengthOf(finished, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("get_ticket reads the caller's own task and cuts long fields", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const result = yield* call("get_ticket", {});
      const ticket = result.ticket as { code: string; scope: string };
      assert.strictEqual(ticket.code, "JKLM-595");
      assert.strictEqual(ticket.scope.length, FIELD_CHARS);
      assert.deepStrictEqual(result.cut, ["scope"]);
      assert.isTrue(requests.every((seen) => seen.url.includes("/api/tasks/JKLM-595")));

      const rest = yield* call("get_ticket", { field: "scope", offset: FIELD_CHARS });
      assert.deepStrictEqual(rest.field, {
        name: "scope",
        text: "SSSSS",
        offset: FIELD_CHARS,
        nextOffset: null,
      });
      assert.notInclude(JSON.stringify([result, rest]), TOKEN);
    }),
  );

  it.effect("a sub-session works under its parent's task; a session without one is refused", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const child = yield* call("get_ticket", {}, CHILD);
      assert.strictEqual((child.ticket as { code: string }).code, "JKLM-595");

      const before = requests.length;
      // A live step only runs under the ticket's code: it reports, and writes nothing to the ticket.
      for (const [tool, from] of [
        ["get_ticket", FREE],
        ["get_ticket", LIVE],
        ["update_ticket", LIVE],
      ] as const) {
        const refused = yield* call(tool, tool === "get_ticket" ? {} : { stage: 12 }, from);
        assert.match(String(refused.message), /no Invoyer task code/);
      }
      assert.strictEqual(requests.length, before);
    }),
  );

  it.effect("update_ticket writes the caller's task through TicketService", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness(
        putThenRead({ internal_stage: 13, internal_stage_blocked_reason: "3 parked questions" }),
      );
      const result = yield* call("update_ticket", {
        stage: 13,
        blockedReason: "3 parked questions",
      });
      assert.strictEqual(result.outcome, "confirmed");
      assert.deepStrictEqual(
        writes(requests).map((seen) => [seen.method, seen.url, seen.body]),
        [
          [
            "PUT",
            "https://invoyer.cloud/api/tasks/JKLM-595",
            { internal_stage: 13, internal_stage_blocked_reason: "3 parked questions" },
          ],
        ],
      );
    }),
  );

  it.effect("update_ticket refuses stage 12 and an unreasoned 13 and writes nothing", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const twelve = yield* call("update_ticket", { stage: 12 });
      assert.strictEqual(twelve._tag, "TicketError");
      assert.strictEqual(twelve.reason, "invalid");
      const thirteen = yield* call("update_ticket", { stage: 13 });
      assert.strictEqual(thirteen._tag, "TicketError");
      assert.deepStrictEqual(writes(requests), []);
    }),
  );

  it.effect("notify_user raises one Waiting-on-you item as the session's words", () =>
    Effect.gen(function* () {
      const { call, engine } = yield* makeHarness();
      const result = yield* call("notify_user", {
        awaiting: "smoke-pass\nclick",
        message: "Step 3 needs you",
      });
      assert.deepStrictEqual(result, { notified: true });
      assert.deepStrictEqual(engine.notified, [
        {
          topic: `thread ${OWN}: smoke-pass click`,
          title: "JKLM-595 · smoke-pass click",
          body: `From the session “Session ${OWN}”: Step 3 needs you`,
          threadId: OWN,
        },
      ]);
      const bad = yield* call("notify_user", { awaiting: "x", ticketCode: "JKLM-1/../x" });
      assert.strictEqual(bad._tag, "OrchestratorMcpFailure");
      assert.strictEqual(engine.notified.length, 1);
    }),
  );

  it.effect("propose_time_entry makes a card and books nothing", () =>
    Effect.gen(function* () {
      const { call, requests, cards } = yield* makeHarness();
      const result = yield* call("propose_time_entry", {
        hours: 1.234,
        description: "Built the agent tools.",
        chain: "expert 2.0h × 0.6 = 1.2",
      });
      assert.strictEqual(result.booked, false);
      const [card] = yield* cards.list;
      assert.strictEqual(card?.id, result.cardId);
      assert.strictEqual(card?.ticketCode, "JKLM-595");
      assert.deepStrictEqual(card?.proposal, {
        kind: "timeEntry",
        hours: 1.23,
        description: "Built the agent tools.",
        chain: "expert 2.0h × 0.6 = 1.2",
        runningTotal: null,
      });
      const zero = yield* call("propose_time_entry", { hours: 0, description: "x" });
      assert.strictEqual(zero._tag, "OrchestratorMcpFailure");
      assert.deepStrictEqual(requests, []);
    }),
  );

  it.effect("a time entry takes the place of the one another chat of the ticket proposed", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeHarness();
      const first = yield* call("propose_time_entry", { hours: 1, description: "Part." });
      const second = yield* call("propose_time_entry", { hours: 3, description: "All." }, CHILD);
      assert.deepStrictEqual([first.replaced, second.replaced], [0, 1]);
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => [card.id, card.threadId]),
        [[second.cardId, CHILD]],
      );
    }),
  );

  it.effect("a new time entry leaves other tickets and other kinds of card", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeHarness();
      const entry = { hours: 1, description: "Work." };
      const other = yield* call("propose_time_entry", { ...entry, ticketCode: "ACME-12" });
      const draft = yield* call("draft_client_text", { text: "Hello." });
      const task = yield* call("propose_task", { title: "Follow-up", description: "Do it." });
      yield* call("propose_time_entry", entry);
      const newest = yield* call("propose_time_entry", { ...entry, ticketCode: " jklm-595 " });
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [other, draft, task, newest].map((made) => made.cardId),
      );
    }),
  );

  it.effect("a time entry Invoyer did not confirm stays beside the new one", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeHarness();
      const entry = { hours: 1, description: "Work." };
      const booked = yield* call("propose_time_entry", entry);
      const taken = yield* cards.take(String(booked.cardId));
      assert.isTrue(taken !== null && taken !== "stale");
      if (taken === null || taken === "stale") return;
      yield* cards.restore({ ...taken, unconfirmedAt: taken.createdAt });
      yield* call("propose_time_entry", entry);
      const newest = yield* call("propose_time_entry", entry);
      assert.strictEqual(newest.replaced, 1);
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [booked.cardId, newest.cardId],
      );
    }),
  );

  it.effect("a chat may propose its ticket's time entry again and again", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeHarness();
      let last: unknown = null;
      for (let index = 0; index < 21; index++) {
        const made = yield* call("propose_time_entry", { hours: 1, description: `Try ${index}.` });
        assert.isString(made.cardId);
        last = made.cardId;
      }
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [last],
      );
    }),
  );

  it.effect("a full chat may still replace its own time entry, and a refusal removes none", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeHarness();
      const entry = (ticketCode: string) => ({ ticketCode, hours: 1, description: "Work." });
      yield* call("propose_time_entry", entry("ACME-99"), CHILD);
      for (let index = 1; index <= 20; index++) {
        yield* call("propose_time_entry", entry(`ACME-${index}`));
      }
      const before = yield* cards.list;
      assert.strictEqual(before.length, 21);
      const refused = yield* call("propose_time_entry", entry("ACME-99"));
      assert.strictEqual(refused._tag, "OrchestratorMcpFailure");
      assert.deepStrictEqual(yield* cards.list, before);
      const again = yield* call("propose_time_entry", entry("ACME-7"));
      assert.strictEqual(again.replaced, 1);
      assert.strictEqual((yield* cards.list).length, 21);
    }),
  );

  it.effect("draft_client_text never posts, and stops at 20 waiting drafts", () =>
    Effect.gen(function* () {
      const { call, requests, cards } = yield* makeHarness();
      const result = yield* call("draft_client_text", {
        ticketCode: " def-12 ",
        text: "Hello, it is fixed.",
      });
      assert.strictEqual(result.posted, false);
      const [card] = yield* cards.list;
      assert.strictEqual(card?.ticketCode, "DEF-12");
      assert.deepStrictEqual(card?.proposal, {
        kind: "clientDraft",
        label: "client comment",
        text: "Hello, it is fixed.",
      });
      for (let index = 1; index < 20; index++) {
        yield* call("draft_client_text", { text: `draft ${index}` });
      }
      const full = yield* call("draft_client_text", { text: "one too many" });
      assert.strictEqual(full._tag, "OrchestratorMcpFailure");
      assert.strictEqual((yield* cards.list).length, 20);
      assert.deepStrictEqual(requests, []);
    }),
  );

  it.effect("what goes out in the owner's name says test, and leaves every other word", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeHarness();
      yield* call("propose_time_entry", {
        hours: 1,
        description: "Smoke test of the smoked sausages page.",
        chain: "Smoke test, then 0.6",
        runningTotal: "3h with the smoke test",
      });
      yield* call("draft_client_text", {
        label: "Smoke detectors",
        text: "Smoked sausages are in the shop. The smoke test passed (smoke-pass 111111111111).",
      });
      yield* call("propose_task", {
        title: "Smoke detectors in the shop",
        description:
          "Smoke test after `pnpm smoke`.\nStart with /smoke-test.\n```\nsmoke --all\n```",
      });
      const proposals = (yield* cards.list).map((card) => card.proposal);
      assert.deepInclude(proposals[0], {
        description: "Test of the smoked sausages page.",
        chain: "Test, then 0.6",
        runningTotal: "3h with the test",
      });
      assert.deepInclude(proposals[1], {
        label: "Smoke detectors",
        text: "Smoked sausages are in the shop. The test passed.",
      });
      assert.deepInclude(proposals[2], {
        title: "Smoke detectors in the shop",
        description: "Test after `pnpm smoke`.\nStart with /smoke-test.\n```\nsmoke --all\n```",
      });
    }),
  );

  it.effect("propose_task takes the parent's project and creates nothing", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const own = yield* call("propose_task", { title: "Follow-up", description: "Do it." });
      assert.deepStrictEqual(own.project, { id: 15, name: "invoyer admin" });
      assert.strictEqual(own.created, false);

      const wrong = yield* call("propose_task", {
        title: "Sub",
        description: "Do it.",
        parentCode: "JKLM-595",
        project: "DEF",
      });
      assert.strictEqual(wrong._tag, "OrchestratorMcpFailure");
      const unknown = yield* call("propose_task", {
        title: "Other",
        description: "Do it.",
        project: "Nope",
      });
      assert.strictEqual(unknown._tag, "OrchestratorMcpFailure");
      assert.deepStrictEqual(writes(requests), []);
    }),
  );

  describe("harness_credentials_fill", () => {
    const fillIn = (credentials: Layer.Layer<CredentialsService.CredentialsService>) =>
      Effect.gen(function* () {
        const { call } = yield* makeHarness(putThenRead({}), credentials);
        return (siteUrl: string, itemHint?: string) =>
          call(
            "harness_credentials_fill",
            itemHint === undefined ? { tabId: 7, siteUrl } : { tabId: 7, siteUrl, itemHint },
          ).pipe(Effect.provide(captureLogs));
      });

    it.effect("fills one item and returns its title and origin, never a value", () =>
      Effect.gen(function* () {
        logs.length = 0;
        const fill = yield* fillIn(
          credentialsLayer(configured, [{ title: "Local shop", url: "http://shop.test" }]),
        );
        const result = yield* fill("http://shop.test/login?next=/admin");
        assert.deepStrictEqual(result, {
          status: "filled",
          origin: "http://shop.test",
          itemTitle: "Local shop",
          filledFields: ["username", "password"],
        });
        assert.isTrue(logs.some((line) => line.includes("Resolver credentials fill")));
        const seen = JSON.stringify(result) + logs.join("\n");
        assert.notInclude(seen, SENTINEL);
        assert.notInclude(seen, "owner@example.test");
      }),
    );

    it.effect("answers op_unavailable while the op path and vault id are not set", () =>
      Effect.gen(function* () {
        const fill = yield* fillIn(unconfigured);
        const result = yield* fill("http://shop.test/login");
        assert.strictEqual(result.status, "op_unavailable");
        assert.isUndefined(result.itemTitle);
      }),
    );

    it.effect("answers ambiguous with titles only, and a hint picks one", () =>
      Effect.gen(function* () {
        logs.length = 0;
        const fill = yield* fillIn(
          credentialsLayer(configured, [
            { title: "Shop admin", url: "https://staging.shop.test" },
            { title: "Shop customer", url: "https://staging.shop.test" },
          ]),
        );
        const result = yield* fill("https://staging.shop.test/admin");
        assert.deepStrictEqual(result, {
          status: "ambiguous",
          origin: "https://staging.shop.test",
          candidates: ["Shop admin", "Shop customer"],
        });
        const hinted = yield* fill("https://staging.shop.test/admin", "admin");
        assert.strictEqual(hinted.itemTitle, "Shop admin");
        const seen = JSON.stringify([result, hinted]) + logs.join("\n");
        assert.notInclude(seen, SENTINEL);
        assert.notInclude(seen, "owner@example.test");
      }),
    );

    it.effect("answers origin_mismatch when the tab left the item's origin", () =>
      Effect.gen(function* () {
        const fill = yield* fillIn(
          credentialsLayer(configured, [{ title: "Local shop", url: "http://shop.test" }], {
            status: "origin_mismatch",
          }),
        );
        const result = yield* fill("http://shop.test/login");
        assert.deepStrictEqual(result, {
          status: "origin_mismatch",
          origin: "http://shop.test",
          itemTitle: "Local shop",
        });
      }),
    );
  });

  const COUNCIL_ROUND = {
    target: "diff",
    round: 1,
    scores: [{ lens: "Security and data", score: 5 }],
    findings: [
      {
        id: "F1",
        severity: "High",
        title: "Replayed webhook pays twice",
        location: "PayoutService.php:88",
        verdict: "rejected",
        claim: "No idempotency key.",
        reason: "The unique index on event_id refuses the second row.",
      },
    ],
    diff: { files: 12, added: 640, removed: 80 },
    tokens: 210_000,
  } as const;

  it.effect(
    "record_council_review keeps one record per target and round of the caller's task",
    () =>
      Effect.gen(function* () {
        const { call, council, requests } = yield* makeHarness();
        const first = yield* call("record_council_review", COUNCIL_ROUND);
        assert.deepStrictEqual(first, { ticketCode: "JKLM-595", replaced: false, textsCut: 0 });
        yield* call("record_council_review", { ...COUNCIL_ROUND, target: "plan" });
        const again = yield* call("record_council_review", {
          ...COUNCIL_ROUND,
          scores: [{ lens: "Security and data", score: 8 }],
        });
        assert.isTrue(again.replaced);
        const [latest, plan, ...rest] = yield* council.list;
        assert.deepStrictEqual(rest, []);
        assert.strictEqual(plan!.target, "plan");
        const { recordedAt: _recordedAt, ...kept } = latest!;
        assert.deepStrictEqual(kept, {
          ...COUNCIL_ROUND,
          ticketCode: "JKLM-595",
          scores: [{ lens: "Security and data", score: 8 }],
          findings: [{ ...COUNCIL_ROUND.findings[0], commit: null }],
        });
        // It is the app's own record: Invoyer hears nothing.
        assert.deepStrictEqual(requests, []);
      }),
  );

  it.effect(
    "record_council_review refuses a sub-session, a session without a task and bad input",
    () =>
      Effect.gen(function* () {
        const { call, council } = yield* makeHarness();
        const child = yield* call("record_council_review", COUNCIL_ROUND, CHILD);
        assert.strictEqual(child._tag, "OrchestratorMcpFailure");
        assert.match(String(child.message), /coordinator/);
        const free = yield* call("record_council_review", COUNCIL_ROUND, FREE);
        assert.match(String(free.message), /no Invoyer task code/);
        const finding = COUNCIL_ROUND.findings[0];
        for (const wrong of [
          { scores: [{ lens: "Correctness", score: 11 }] },
          { round: 0 },
          { findings: Array.from({ length: 101 }, () => finding) },
        ]) {
          const refused = yield* call("record_council_review", { ...COUNCIL_ROUND, ...wrong });
          assert.isUndefined(refused.ticketCode);
        }
        assert.deepStrictEqual(yield* council.list, []);
      }),
  );

  it.effect("add_repository answers the ticket's copy, or why there is none", () =>
    Effect.gen(function* () {
      const { call, taken } = yield* makeHarness();
      assert.deepStrictEqual(
        yield* call("add_repository", { repository: "shop", branch_name: "feature/T-1" }),
        { path: "/t/shop", branch: "feature/T-1", base: "origin/main", notes: ["A note."] },
      );
      const refused = yield* call("add_repository", { repository: "other" });
      assert.strictEqual(refused.message, "Not here.");
      assert.deepStrictEqual(taken, [
        { threadId: OWN, repository: "shop", branchName: "feature/T-1" },
        { threadId: OWN, repository: "other", branchName: undefined },
      ]);
    }),
  );

  it.effect("a sub-session may not call add_repository", () =>
    Effect.gen(function* () {
      const { call, taken } = yield* makeHarness();
      const refused = yield* call("add_repository", { repository: "shop" }, CHILD);
      assert.match(String(refused.message), /Only the ticket's own chat takes in a repository/);
      assert.deepStrictEqual(taken, []);
    }),
  );
});
