import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { OpenAiAccount } from "./OpenAiAccount.ts";
import {
  codexCalls,
  codexSignedIn,
  MARKER,
  openAiAccountLayerTest,
  SIGN_IN_URL,
  signInState,
} from "./OpenAiAccount.testkit.ts";
import { runFolder } from "../runFolder.ts";
import { testHome } from "./testHome.testkit.ts";

const read = Effect.flatMap(OpenAiAccount, (openAi) => openAi.read);

// The stand-in is a /bin/sh script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("OpenAiAccount", () => {
  it.live("tells who is signed in, the plan and the limits", () =>
    Effect.gen(function* () {
      yield* codexSignedIn("chatgpt");
      assert.deepStrictEqual(yield* read, {
        state: "signedIn",
        email: "someone@example.test",
        plan: "ChatGPT Plus",
        windows: [
          { kind: "session", utilization: 0.37, resetsAt: 4_000_000_000 },
          { kind: "weekly", utilization: 1, resetsAt: null },
        ],
      });
    }).pipe(Effect.provide(openAiAccountLayerTest())),
  );

  // A model run starts with `thread/start`, and the rules lie in the owner's Codex home.
  it.live("asks for the account and its limits only, in a home without the owner's rules", () =>
    Effect.gen(function* () {
      yield* codexSignedIn("chatgpt");
      yield* read;
      const [call, ...more] = yield* codexCalls;
      assert.deepStrictEqual(more, []);
      assert.deepStrictEqual(call!.asked, [
        "initialize",
        "initialized",
        "account/read",
        "account/rateLimits/read",
      ]);
      assert.deepStrictEqual(call!.files, ["auth.json@", "config.toml"]);
      assert.notStrictEqual(call!.home, `${yield* testHome}/.codex`);
      // Where no chat's command writes: the temp folder is every chat's.
      assert.isTrue(call!.home.startsWith(`${yield* runFolder}/`), call!.home);
      assert.deepStrictEqual(call!.keys, []);
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists(call!.home));
      // Taking the home away takes the link, never the sign-in.
      assert.strictEqual(
        yield* fs.readFileString(`${yield* testHome}/.codex/auth.json`),
        '{"as":"chatgpt"}',
      );
      assert.strictEqual(yield* fs.readFileString(`${yield* testHome}/.codex/AGENTS.md`), MARKER);
    }).pipe(Effect.provide(openAiAccountLayerTest())),
  );

  it.live(
    "tells a signed-out Codex, one with an API key, and one whose limits are odd or not readable",
    () =>
      Effect.gen(function* () {
        const none = { email: null, plan: null, windows: null };
        const stateFor = (as: string | null) =>
          Effect.andThen(codexSignedIn(as), read).pipe(Effect.provide(openAiAccountLayerTest()));
        assert.deepStrictEqual(yield* stateFor(null), { state: "signedOut", ...none });
        assert.deepStrictEqual(yield* stateFor("apiKey"), { state: "otherSignIn", ...none });
        // Of two limits of one kind the fuller one holds the reviews back.
        assert.deepInclude(yield* stateFor("capped"), {
          plan: "ChatGPT Plus",
          windows: [{ kind: "monthly", utilization: 0.9, resetsAt: 4_000_000_000 }],
        });
        assert.deepInclude(yield* stateFor("noLimits"), {
          state: "signedIn",
          email: "someone@example.test",
          plan: "ChatGPT Plus",
          windows: null,
        });
      }),
  );

  it.live("says that Codex is not installed", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* read).state, "notInstalled");
      const openAi = yield* OpenAiAccount;
      yield* openAi.start({ ownerSessionId: "owner", callbackMode: "server" });
      const failed = yield* signInState(({ phase }) => phase === "failed");
      assert.strictEqual(failed.message, "Codex is not installed. Install Codex, then sign in.");
    }).pipe(Effect.provide(openAiAccountLayerTest({ installed: false }))),
  );

  it.effect("gives up on a Codex that does not answer, and asks again next time", () =>
    Effect.gen(function* () {
      yield* codexSignedIn("hang");
      const asking = yield* Effect.forkChild(Effect.flip(read));
      yield* Effect.andThen(TestClock.adjust("1 minute"), Effect.yieldNow).pipe(
        Effect.repeat({ until: () => asking.pollUnsafe() !== undefined }),
      );
      assert.strictEqual((yield* Fiber.join(asking)).message, "Codex did not answer. Try again.");
      yield* codexSignedIn("chatgpt");
      assert.strictEqual((yield* read).state, "signedIn");
    }).pipe(Effect.provide(openAiAccountLayerTest())),
  );

  it.effect("starts Codex once a minute at most, however many pages ask", () =>
    Effect.gen(function* () {
      yield* codexSignedIn("chatgpt");
      yield* Effect.all([read, read], { concurrency: "unbounded" });
      yield* TestClock.adjust("59 seconds");
      yield* read;
      assert.lengthOf(yield* codexCalls, 1);
      yield* TestClock.adjust("2 seconds");
      yield* read;
      assert.lengthOf(yield* codexCalls, 2);
    }).pipe(Effect.provide(openAiAccountLayerTest())),
  );

  it.live("signs in with ChatGPT in Codex's own home, and only this device sees the link", () =>
    Effect.gen(function* () {
      const openAi = yield* OpenAiAccount;
      assert.strictEqual((yield* read).state, "signedOut");
      yield* openAi.start({ ownerSessionId: "owner", callbackMode: "server" });
      const waiting = yield* signInState(({ phase }) => phase === "waiting");
      assert.deepInclude(waiting.interaction, { type: "browser", url: SIGN_IN_URL });
      const other = yield* signInState(({ phase }) => phase === "waiting", "another device");
      assert.isNull(other.interaction ?? null);
      assert.isNull(other.authorizationUrl);
      yield* openAi.cancel({ ownerSessionId: "owner", flowId: waiting.flowId! });

      yield* (yield* FileSystem.FileSystem).writeFileString(
        `${yield* testHome}/finish-sign-in`,
        "",
      );
      yield* openAi.start({ ownerSessionId: "owner", callbackMode: "client" });
      yield* signInState(({ phase }) => phase === "succeeded");
      // At once, not only after the minute.
      assert.strictEqual((yield* read).state, "signedIn");
      const asked = (yield* codexCalls).flatMap((call) =>
        call.asked.some((method) => method.startsWith("account/login/start"))
          ? [{ home: call.home, method: call.asked[2] }]
          : [],
      );
      const home = `${yield* testHome}/.codex`;
      assert.deepStrictEqual(asked, [
        { home, method: "account/login/start chatgpt" },
        { home, method: "account/login/start chatgptDeviceCode" },
      ]);
    }).pipe(Effect.provide(openAiAccountLayerTest())),
  );

  // Through a link Codex would delete the link, and leave a sign-in that no longer works.
  it.live("signs Codex itself out", () =>
    Effect.gen(function* () {
      yield* codexSignedIn("chatgpt");
      assert.strictEqual((yield* read).state, "signedIn");
      yield* (yield* OpenAiAccount).signOut;
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists(`${yield* testHome}/.codex/auth.json`));
      assert.strictEqual((yield* read).state, "signedOut");
    }).pipe(Effect.provide(openAiAccountLayerTest())),
  );
});
