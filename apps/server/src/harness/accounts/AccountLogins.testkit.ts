import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import type { recordingEngine } from "../units/testEngine.testkit.ts";
import { AccountLogins, layer as accountLoginsLayer } from "./AccountLogins.ts";
import { layer as accountRouterLayer } from "./AccountRouter.ts";
import { temporaryHome, testHome } from "./testHome.testkit.ts";

export const SIGN_IN_URL = "https://claude.ai/oauth/authorize?abc123";

/**
 * `claude auth`, signing in as whoever the pasted code names. It writes every call to
 * `<home>/calls` with the folder and token it was given, and refuses to run without a folder:
 * that would be the owner's own ~/.claude.
 */
const fakeClaude = (home: string) => `#!/bin/sh
dir="$CLAUDE_CONFIG_DIR"
echo "$1 $2 $3 dir=$dir token=\${CLAUDE_CODE_OAUTH_TOKEN-none}" >> '${home}/calls'
case "$dir" in '${home}'/.claude-logins/*) ;; *) exit 9 ;; esac
case "$1 $2" in
"auth login")
  echo '${SIGN_IN_URL}'
  IFS= read -r code || exit 1
  case "$code" in *@*) ;; *) exit 1 ;; esac
  printf '{"oauthAccount":{"emailAddress":"%s","organizationUuid":"org-1"}}' "$code" > "$dir/.claude.json"
  printf claude.ai > "$dir/signed-in"
  ;;
"auth status")
  if [ -e "$dir/signed-in" ]; then
    printf '{"loggedIn":true,"authMethod":"%s"}' "$(cat "$dir/signed-in")"
    exit 0
  fi
  echo '{"loggedIn":false,"authMethod":"none"}'
  exit 1
  ;;
"auth logout")
  [ -e "$dir/refuse-logout" ] && exit 1
  [ -e "$dir/signed-in" ] || exit 1
  rm -f "$dir/signed-in"
  ;;
esac
`;

/** The real service, router and sign-in over a fake `claude`, in a temporary home. Test-only. */
export const accountLoginsLayerTest = (
  recorded: Pick<ReturnType<typeof recordingEngine>, "engine">,
) =>
  accountLoginsLayer.pipe(
    Layer.provideMerge(accountRouterLayer),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(HarnessEngine, recorded.engine),
        ServerConfig.layerTest(process.cwd(), { prefix: "harness-logins-test-" }),
        Layer.succeed(HostProcess.Environment, {
          PATH: "/usr/bin:/bin",
          CLAUDE_CODE_OAUTH_TOKEN: "main-token",
          CLAUDE_CONFIG_DIR: "/from/the/server",
        }),
        Layer.effect(
          ServerSettingsService,
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const home = yield* testHome;
            yield* fs.makeDirectory(`${home}/.claude`);
            yield* fs.writeFileString(`${home}/.claude/settings.json`, "{}");
            yield* fs.writeFileString(`${home}/claude`, fakeClaude(home), { mode: 0o755 });
            return {
              getSettings: Effect.succeed({
                providerInstances: {
                  [ProviderInstanceId.make("claudeAgent")]: {
                    driver: ProviderDriverKind.make("claudeAgent"),
                    config: { binaryPath: `${home}/claude` },
                  },
                },
              }),
            } as never;
          }),
        ),
        Layer.effect(
          ProcessRunner.ProcessRunner,
          Effect.map(ProcessRunner.make(), (runner) =>
            ProcessRunner.ProcessRunner.of({
              run: (input) =>
                input.command.endsWith("security")
                  ? Effect.die("a test must not reach the Keychain")
                  : runner.run(input),
            }),
          ),
        ),
      ),
    ),
    Layer.provideMerge(temporaryHome),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

/** The first sign-in state of the login that satisfies `done`, as this device sees it. */
export const loginState = Effect.fn("loginState")(function* (
  accountId: string,
  done: (state: ProviderAuthState) => boolean,
  ownerSessionId = "owner",
) {
  const logins = yield* AccountLogins;
  return yield* logins
    .watch({ accountId, ownerSessionId })
    .pipe(Stream.filter(done), Stream.runHead, Effect.map(Option.getOrThrow));
});

const ENDED = ["succeeded", "failed", "cancelled"];

/** Starts the sign-in and pastes this code, which the fake takes for the account's email. */
export const signIn = Effect.fn("signIn")(function* (accountId: string, code: string) {
  const logins = yield* AccountLogins;
  const flow = { accountId, ownerSessionId: "owner" };
  yield* logins.start({ ...flow, callbackMode: "client" });
  const { flowId } = yield* loginState(accountId, (state) => state.phase === "waiting");
  yield* logins.complete({ ...flow, flowId: flowId ?? "", callbackUrl: code });
  return yield* loginState(accountId, (state) => ENDED.includes(state.phase));
});
