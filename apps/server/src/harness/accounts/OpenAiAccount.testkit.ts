import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import { layer as openAiAccountLayer, OpenAiAccount } from "./OpenAiAccount.ts";
import { temporaryHome, testHome } from "./testHome.testkit.ts";

export const MARKER = "MARKER-the-owners-private-rules";
export const SIGN_IN_URL = "https://auth.openai.com/oauth/authorize?state=s";

/** What one start of the stand-in saw. */
const Call = Schema.Struct({
  home: Schema.String,
  /** Its home at the start; a link ends in "@". */
  files: Schema.Array(Schema.String),
  asked: Schema.Array(Schema.String),
  keys: Schema.Array(Schema.String),
});
const decodeCall = Schema.decodeUnknownEffect(Schema.fromJsonString(Call));

/**
 * `codex app-server`, signed in as whatever auth.json of its home says: `{"as":"chatgpt"}`,
 * `"apiKey"`, `"noLimits"`, `"capped"` (a monthly plan with a monthly cap) or `"hang"`. Like the real one it signs out by deleting that file, or
 * only the link to it.
 */
const standIn = (home: string) => `
import * as fs from "node:fs";
import * as readline from "node:readline";
const dir = process.env.CODEX_HOME ?? "${home}/.codex";
const file = dir + "/auth.json";
const as = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")).as; } catch { return null; } };
const call = "${home}/calls/" + String(process.hrtime.bigint()).padStart(20, "0") + "-" + process.pid;
const files = fs.readdirSync(dir).sort().map((name) => name + (fs.lstatSync(dir + "/" + name).isSymbolicLink() ? "@" : ""));
const keys = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"].filter((name) => process.env[name] !== undefined);
const asked = [];
const save = () => fs.writeFileSync(call, JSON.stringify({ home: dir, files, asked, keys }));
save();
const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const window = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });
const answers = {
  initialize: () => ({ userAgent: "mock/0.175.0", codexHome: dir, platformFamily: "unix", platformOs: "macos" }),
  "account/read": () => ({
    account: as() === null ? null : as() === "apiKey" ? { type: "apiKey" } : { type: "chatgpt", email: "someone@example.test", planType: "plus" },
    requiresOpenaiAuth: true,
  }),
  "account/rateLimits/read": () => {
    if (as() === "noLimits") return undefined;
    if (as() === "capped") {
      const individualLimit = { limit: "10", used: "9", remainingPercent: 10, resetsAt: 4000000000 };
      return { rateLimits: { limitId: "codex", planType: "unknown", primary: window(20, 43200, 4000000000), individualLimit } };
    }
    const rateLimits = { limitId: "codex", planType: "plus", primary: window(37, 300, 4000000000), secondary: window(100, 10080, null) };
    return { rateLimits, rateLimitsByLimitId: { codex: rateLimits } };
  },
  "account/login/start": ({ type }) =>
    type === "chatgpt"
      ? { type, loginId: "login", authUrl: "${SIGN_IN_URL}" }
      : { type, loginId: "login", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" },
  "account/login/cancel": () => ({ status: "canceled" }),
  "account/logout": () => (fs.rmSync(file, { force: true }), {}),
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  asked.push(method === "account/login/start" ? method + " " + params.type : method);
  save();
  if (id === undefined || (as() === "hang" && method === "account/read")) return;
  const result = answers[method]?.(params ?? {});
  say(result === undefined ? { id, error: { code: -32603, message: "no" } } : { id, result });
  if (method === "account/login/start" && fs.existsSync("${home}/finish-sign-in")) {
    fs.writeFileSync(file, '{"as":"chatgpt"}');
    say({ method: "account/login/completed", params: { loginId: "login", success: true, error: null } });
  }
});
`;

/** The owner's Codex home, signed in as this; null signs it out. */
export const codexSignedIn = Effect.fn("codexSignedIn")(function* (as: string | null) {
  const fs = yield* FileSystem.FileSystem;
  const file = `${yield* testHome}/.codex/auth.json`;
  yield* as === null
    ? fs.remove(file, { force: true })
    : fs.writeFileString(file, `{"as":"${as}"}`);
});

export const codexCalls = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = `${yield* testHome}/calls`;
  const names = (yield* fs.readDirectory(dir)).toSorted();
  return yield* Effect.forEach(names, (name) =>
    Effect.flatMap(fs.readFileString(`${dir}/${name}`), decodeCall),
  );
});

/** The real service over the stand-in, in a made-up home. Test-only. */
export const openAiAccountLayerTest = (options: { readonly installed?: boolean } = {}) =>
  openAiAccountLayer.pipe(
    Layer.provideMerge(
      Layer.effect(
        HostProcess.Environment,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const home = yield* testHome;
          for (const name of [".codex", "bin", "calls"]) yield* fs.makeDirectory(`${home}/${name}`);
          yield* fs.writeFileString(`${home}/.codex/AGENTS.md`, MARKER);
          yield* fs.writeFileString(`${home}/codex.mjs`, standIn(home));
          if (options.installed !== false) {
            yield* fs.writeFileString(
              `${home}/bin/codex`,
              `#!/bin/sh\nexec "${process.execPath}" "${home}/codex.mjs"\n`,
              { mode: 0o755 },
            );
          }
          return {
            HOME: home,
            PATH: `${home}/bin:/usr/bin:/bin`,
            OPENAI_API_KEY: "key",
            CODEX_API_KEY: "key",
            CODEX_ACCESS_TOKEN: "key",
          };
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "openai-account-" })),
    Layer.provideMerge(temporaryHome),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

/** The first sign-in state that satisfies `done`, as this device sees it. */
export const signInState = Effect.fn("signInState")(function* (
  done: (state: ProviderAuthState) => boolean,
  ownerSessionId = "owner",
) {
  const openAi = yield* OpenAiAccount;
  return yield* openAi
    .watch(ownerSessionId)
    .pipe(Stream.filter(done), Stream.runHead, Effect.map(Option.getOrThrow));
});
