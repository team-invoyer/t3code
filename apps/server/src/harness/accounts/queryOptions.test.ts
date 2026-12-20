import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import * as Layer from "effect/Layer";

import { HarnessGate } from "../gate/HarnessGate.ts";
import { layer as sessionRuleLayer } from "../tickets/sessionRule.ts";
import { AccountRefused, AccountRouter } from "./AccountRouter.ts";
import {
  harnessQueryOptions,
  MAIN_SESSION_DISALLOWED_TOOLS,
  SESSION_RULES,
  type HarnessQueryFields,
} from "./queryOptions.ts";
import { SharedHomeViolation } from "./sharedHome.ts";
import {
  harnessGateOrRefuse,
  harnessOwnerMessage,
  harnessThreadQueryOptions,
  isMainSession,
  threadNeeds,
  threadTicketCode,
} from "./threadQueryOptions.ts";

const shell = { zdotdir: "/state/zsh", envFile: "/state/session-env.sh" };
const host = { PATH: "/host", INVOYER_API_TOKEN: "host-secret" };

const t3Options: HarnessQueryFields = {
  permissionMode: "default",
  env: {
    PATH: "/bin",
    INVOYER_API_TOKEN: "i",
    ANTHROPIC_API_KEY: "k",
    CLAUDE_CONFIG_DIR: "/custom",
    CLAUDE_CODE_ENABLE_CFC: "1",
  },
  extraArgs: { "thinking-display": "summarized", chrome: null },
  disallowedTools: ["WebFetch", "EnterWorktree"],
  systemPrompt: { type: "preset", preset: "claude_code", append: "T3 rules" },
};

it.effect("a token account runs on the shared home with the owner's settings and no secrets", () =>
  Effect.gen(function* () {
    const options = yield* harnessQueryOptions(t3Options, {
      token: "tok-a",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
    });
    assert.deepStrictEqual(options.env, {
      PATH: "/bin",
      CLAUDE_CODE_OAUTH_TOKEN: "tok-a",
      ZDOTDIR: shell.zdotdir,
      CLAUDE_ENV_FILE: shell.envFile,
    });
    assert.deepStrictEqual(options.settingSources, ["user", "project", "local"]);
    assert.strictEqual(options.permissionMode, "bypassPermissions");
    assert.isTrue(options.allowDangerouslySkipPermissions);
    assert.deepStrictEqual(options.disallowedTools, ["WebFetch", "EnterWorktree", "ExitWorktree"]);
    assert.deepStrictEqual(options.extraArgs, {
      "thinking-display": "summarized",
      "no-chrome": null,
    });
    assert.deepStrictEqual(options.systemPrompt, {
      type: "preset",
      preset: "claude_code",
      append: `T3 rules\n\n${SESSION_RULES}`,
    });
  }),
);

it.effect("a ticket's main session gets Chrome on the signed-in account, with no token", () =>
  Effect.gen(function* () {
    const leaky: HarnessQueryFields = {
      ...t3Options,
      env: { ...t3Options.env, CLAUDE_CODE_OAUTH_TOKEN: "leaked" },
    };
    const options = yield* harnessQueryOptions(leaky, {
      token: null,
      mainSession: true,
      chrome: true,
      shell,
      hostEnvironment: host,
    });
    assert.deepStrictEqual(options.extraArgs, { "thinking-display": "summarized", chrome: null });
    // Smoke runs use the owner's real Chrome only: no Playwright, no T3 browser panel.
    for (const tool of [
      "mcp__playwright",
      "mcp__playwright__*",
      "mcp__t3-code__preview_open",
      "mcp__t3-code__preview_act",
      "mcp__t3-code__t3_preview_list",
    ]) {
      assert.include(options.disallowedTools ?? [], tool);
      assert.include(MAIN_SESSION_DISALLOWED_TOOLS, tool);
    }
    assert.isUndefined(options.env.CLAUDE_CODE_OAUTH_TOKEN);
    assert.strictEqual(options.env.CLAUDE_CODE_ENABLE_CFC, "1");
  }),
);

it.effect("without a T3 env the host env is the base, stripped of secrets", () =>
  Effect.gen(function* () {
    const { env: _env, ...rest } = t3Options;
    const noEnv: HarnessQueryFields = rest;
    const options = yield* harnessQueryOptions(noEnv, {
      token: "tok-a",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
    });
    assert.strictEqual(options.env.PATH, "/host");
    assert.isUndefined(options.env.INVOYER_API_TOKEN);
  }),
);

it.effect("adds the session rules when T3 set no system prompt", () =>
  Effect.gen(function* () {
    const { systemPrompt: _prompt, ...rest } = t3Options;
    const noPrompt: HarnessQueryFields = rest;
    const options = yield* harnessQueryOptions(noPrompt, {
      token: "tok-a",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
    });
    assert.deepStrictEqual(options.systemPrompt, {
      type: "preset",
      preset: "claude_code",
      append: SESSION_RULES,
    });
  }),
);

it.effect("a blank token never reaches query()", () =>
  Effect.gen(function* () {
    const error = yield* harnessQueryOptions(t3Options, {
      token: " ",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
    }).pipe(Effect.flip);
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

const thread = {
  id: ThreadId.make("thread-1"),
  issues: [
    { tracker: "linear", key: "ENG-1" },
    { tracker: "invoyer", key: " brc-42 " },
  ],
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread-1"),
  },
} as unknown as Parameters<typeof threadNeeds>[0];

it("a thread's needs come from its Invoyer link and whether it is the main session", () => {
  assert.deepStrictEqual(threadNeeds(thread), { ticketCode: "BRC-42", chrome: true });
  assert.isNull(threadTicketCode({ issues: [] }));
  assert.isFalse(
    isMainSession({
      ...thread,
      lineage: { ...thread.lineage, parentThreadId: ThreadId.make("parent") },
    }),
  );
  assert.isFalse(isMainSession({ ...thread, delegatedFrom: {} as never }));
  assert.isTrue(isMainSession({ ...thread, delegatedFrom: null as never }));
  assert.isFalse(isMainSession({ ...thread, lineage: { ...thread.lineage, sideChat: true } }));
});

it.effect("without the account router a thread keeps T3's own options", () =>
  Effect.gen(function* () {
    const options = yield* harnessThreadQueryOptions(t3Options, thread, host);
    assert.strictEqual(options, t3Options);
  }),
);

it.effect(
  "in Harness mode a missing router or gate refuses the session instead of running it",
  () =>
    Effect.gen(function* () {
      const refused = yield* harnessThreadQueryOptions(t3Options, thread, host).pipe(
        Effect.flip,
        Effect.provide(sessionRuleLayer),
      );
      assert.instanceOf(refused, AccountRefused);
      const noGate = yield* harnessGateOrRefuse().pipe(
        Effect.flip,
        Effect.provide(sessionRuleLayer),
      );
      assert.include(noGate.message, "gate is not running");
      // Outside Harness T3 runs as it always did.
      assert.isTrue((yield* harnessGateOrRefuse())._tag === "None");
      const gate = yield* harnessGateOrRefuse().pipe(
        Effect.provide(
          Layer.merge(sessionRuleLayer, Layer.succeed(HarnessGate, {} as HarnessGate["Service"])),
        ),
      );
      assert.isTrue(gate._tag === "Some");
    }),
);

it.effect("an unattended main session runs without Chrome but still without other browsers", () =>
  Effect.gen(function* () {
    const options = yield* harnessQueryOptions(t3Options, {
      token: "tok-a",
      mainSession: true,
      chrome: false,
      shell,
      hostEnvironment: host,
    });
    assert.deepStrictEqual(options.extraArgs, {
      "thinking-display": "summarized",
      "no-chrome": null,
    });
    assert.isUndefined(options.env.CLAUDE_CODE_ENABLE_CFC);
    assert.include(options.disallowedTools ?? [], "mcp__playwright__*");
  }),
);

it.effect("the owner's own message makes an unattended thread attended", () =>
  Effect.gen(function* () {
    const attended: Array<string> = [];
    const router = Layer.succeed(AccountRouter, {
      markAttended: (threadId: string) => Effect.sync(() => void attended.push(threadId)),
    } as never);
    yield* harnessOwnerMessage("t1", "agent").pipe(Effect.provide(router));
    assert.deepStrictEqual(attended, []);
    yield* harnessOwnerMessage("t1", "user").pipe(Effect.provide(router));
    assert.deepStrictEqual(attended, ["t1"]);
  }),
);

it.effect(
  "every Harness session starts with the native host's folders denied for read and its socket folder for write",
  () =>
    Effect.gen(function* () {
      const hostFolders = [
        "/Users/o/Library/Application Support/Harness/native-host",
        "/Users/o/.harness/run",
      ];
      for (const mainSession of [true, false]) {
        const options = yield* harnessQueryOptions(
          {
            ...t3Options,
            sandbox: {
              enabled: true,
              filesystem: { denyRead: ["/secret"], denyWrite: ["/ro"], allowWrite: ["/w"] },
            },
          },
          { token: null, mainSession, chrome: mainSession, shell, hostEnvironment: host },
        ).pipe(Effect.provideService(HostProcess.HomeDirectory, "/Users/o"));
        assert.deepStrictEqual(options.sandbox, {
          enabled: true,
          filesystem: {
            denyRead: ["/secret", ...hostFolders],
            denyWrite: ["/ro", "/Users/o/.harness/run"],
            allowWrite: ["/w"],
          },
        });
      }
      const bare = yield* harnessQueryOptions(t3Options, {
        token: null,
        mainSession: false,
        chrome: false,
        shell,
        hostEnvironment: host,
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/Users/o"));
      assert.deepStrictEqual(bare.sandbox, {
        filesystem: { denyRead: hostFolders, denyWrite: ["/Users/o/.harness/run"] },
      });
    }),
);
