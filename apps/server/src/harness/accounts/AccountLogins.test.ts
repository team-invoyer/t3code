import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { HarnessEngineError } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { AccountLogins, layer as accountLoginsLayer } from "./AccountLogins.ts";
import {
  accountLoginsLayerTest,
  loginState,
  signIn,
  SIGN_IN_URL,
} from "./AccountLogins.testkit.ts";
import { AccountChangeRefused, AccountRouter, MAIN_ACCOUNT_ID } from "./AccountRouter.ts";
import { testHome } from "./testHome.testkit.ts";

const BRC = "login-brc";
const chrome = (ticketCode: string) => ({ ticketCode, chrome: true });

const refused = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => {
      assert.instanceOf(error, AccountChangeRefused);
      return (error as AccountChangeRefused).message;
    }),
  );
const folder = Effect.map(testHome, (home) => `${home}/.claude-logins/brc/.claude`);
const calls = Effect.gen(function* () {
  const file = `${yield* testHome}/calls`;
  const text = yield* (yield* FileSystem.FileSystem)
    .readFileString(file)
    .pipe(Effect.orElseSucceed(() => ""));
  return text.split("\n").filter((line) => line !== "");
});
const accountOf = (id: string) =>
  Effect.flatMap(AccountRouter, (router) => router.list()).pipe(
    Effect.map((all) => all.find((account) => account.id === id)),
  );
const confirm = (accountId: string, email = "brc@example.com") =>
  Effect.flatMap(AccountLogins, (logins) => logins.confirm({ accountId, email }));
const addBrc = Effect.flatMap(AccountLogins, (logins) =>
  logins.add({ label: "BRC", reservedFor: "brc" }),
);
/** A BRC login the owner signed in and confirmed. */
const confirmedBrc = Effect.gen(function* () {
  yield* addBrc;
  yield* signIn(BRC, "brc@example.com");
  return yield* (yield* AccountLogins).confirm({ accountId: BRC, email: "brc@example.com" });
});

// The fixture is a /bin/sh script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("AccountLogins", () => {
  it.live("adding a login makes its folder and runs nothing yet", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const added = yield* addBrc;
      assert.deepInclude(added, {
        id: BRC,
        label: "BRC",
        kind: "signedIn",
        reservedFor: "BRC",
        identity: null,
      });
      const fs = yield* FileSystem.FileSystem;
      assert.strictEqual(
        yield* fs.readLink(`${yield* folder}/hooks`),
        `${yield* testHome}/.claude/hooks`,
      );
      assert.deepStrictEqual(yield* calls, []);
      const error = yield* router
        .placeThread({ threadId: "t1", needs: chrome("BRC-1") })
        .pipe(Effect.flip);
      assert.include(error.message, "The BRC login is signed out.");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("a second login for the same prefix is fine; a taken or odd name is refused", () =>
    Effect.gen(function* () {
      const logins = yield* AccountLogins;
      yield* addBrc;
      const second = yield* logins.add({ label: " BRC 2 ", reservedFor: "BRC" });
      assert.deepInclude(second, { id: "login-brc-2", label: "BRC 2", reservedFor: "BRC" });
      const open = yield* logins.add({ label: "Work", reservedFor: null });
      assert.isNull(open.reservedFor);
      const refusal = (label: string, reservedFor: string | null) =>
        refused(logins.add({ label, reservedFor }));
      assert.strictEqual(yield* refusal("brc", null), "There is already a login with this name.");
      for (const label of ["../x", "", "check"]) {
        assert.strictEqual(
          yield* refusal(label, null),
          "Use letters, numbers and dashes in the name.",
        );
      }
      for (const prefix of ["B", "BRC-1", "ABCDEFGHIJK"]) {
        assert.strictEqual(
          yield* refusal("Other", prefix),
          "A ticket prefix has 2 to 10 letters.",
          prefix,
        );
      }
      const ids = (yield* (yield* AccountRouter).list()).map(({ id }) => id);
      assert.deepStrictEqual(ids, [MAIN_ACCOUNT_ID, BRC, "login-brc-2", "login-work"]);
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live(
    "signing in runs in the login's folder, without Main's token, and then is confirmed",
    () =>
      Effect.gen(function* () {
        yield* addBrc;
        assert.strictEqual((yield* signIn(BRC, "brc@example.com")).phase, "succeeded");
        const dir = yield* folder;
        for (const call of yield* calls) assert.include(call, `dir=${dir} token=none`);
        assert.include((yield* calls)[0], "auth login --claudeai");
        // Signed in is not enough: the owner says it is the right account, and the chat says so.
        const waiting = yield* (yield* AccountRouter)
          .placeThread({ threadId: "t1", needs: chrome("BRC-1") })
          .pipe(Effect.flip);
        assert.strictEqual(
          waiting.message,
          "No account may run this session: The BRC login is not confirmed yet. Confirm it under Accounts & usage.",
        );
        assert.isNull((yield* accountOf(BRC))?.identity);
        assert.strictEqual((yield* accountOf(BRC))?.meter.status, "needsSignIn");
        const confirmed = yield* confirm(BRC);
        assert.deepStrictEqual(confirmed.identity, {
          email: "brc@example.com",
          organizationId: "org-1",
        });
        assert.strictEqual(confirmed.meter.status, "usable");
        const placed = yield* (yield* AccountRouter).placeThread({
          threadId: "t1",
          needs: chrome("BRC-1"),
        });
        assert.strictEqual(placed.login?.configDir, dir);
      }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("confirming refuses what is not a signed-in subscription of its own", () =>
    Effect.gen(function* () {
      const logins = yield* AccountLogins;
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* folder.pipe(Effect.tap(() => addBrc));
      const write = (file: string, text: string) => fs.writeFileString(file, text);
      const account = (emailAddress: string, organizationUuid?: string) =>
        JSON.stringify({ oauthAccount: { emailAddress, organizationUuid } });
      assert.include(yield* refused(confirm(BRC)), "is not signed in yet");
      yield* write(`${dir}/signed-in`, "apiKeyHelper");
      yield* write(`${dir}/.claude.json`, account("brc@example.com", "org"));
      assert.include(yield* refused(confirm(BRC)), "Claude subscription");
      yield* write(`${dir}/signed-in`, "claude.ai");
      yield* write(`${dir}/.claude.json`, account("brc@example.com"));
      assert.include(yield* refused(confirm(BRC)), "does not say");
      // Main's account, and one another login has: their Chrome windows could not be told apart.
      yield* write(`${yield* testHome}/.claude.json`, account("me@main.example", "org"));
      yield* write(`${dir}/.claude.json`, account("ME@main.example", "org"));
      assert.include(yield* refused(confirm(BRC, "me@main.example")), "already attached as Main");
      yield* write(`${dir}/.claude.json`, account("brc@example.com", "org"));
      yield* confirm(BRC);
      yield* logins.add({ label: "Work", reservedFor: null });
      yield* signIn("login-work", "brc@example.com");
      assert.include(yield* refused(confirm("login-work")), "already attached as BRC");
      assert.include(yield* refused(confirm(MAIN_ACCOUNT_ID)), "not an extra login");
      assert.include(yield* refused(confirm("login-gone")), "not an extra login");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("confirming stores nobody but the account the owner saw", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* addBrc;
      yield* signIn(BRC, "other@example.com");
      const added = yield* accountOf(BRC);
      const swapped =
        "Now other@example.com is signed in, not brc@example.com. Check it and confirm again.";
      assert.strictEqual(yield* refused(confirm(BRC, " brc@example.com ")), swapped);
      assert.deepStrictEqual(yield* accountOf(BRC), added);
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") }).pipe(Effect.flip);

      yield* signIn(BRC, "brc@example.com");
      const stored = yield* confirm(BRC, " BRC@example.com ");
      assert.deepStrictEqual(stored.identity, {
        email: "brc@example.com",
        organizationId: "org-1",
      });
      assert.deepStrictEqual(yield* accountOf(BRC), stored);
      // A login that was confirmed before keeps whom it was confirmed for.
      yield* signIn(BRC, "other@example.com");
      const marked = yield* accountOf(BRC);
      assert.strictEqual(yield* refused(confirm(BRC)), swapped);
      assert.deepStrictEqual(yield* accountOf(BRC), marked);
      assert.strictEqual(marked?.identity?.email, "brc@example.com");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("confirming another account stops the chats that began under the old one", () => {
    const recorded = recordingEngine();
    /** Whom the login was confirmed as whenever a chat was closed. */
    const closedUnder: Array<string | null | undefined> = [];
    let look: Effect.Effect<void> = Effect.void;
    let stuck = false;
    const engine: typeof recorded.engine = {
      ...recorded.engine,
      closeSession: (input) =>
        Effect.suspend(() => look).pipe(
          Effect.andThen(
            stuck
              ? Effect.fail(new HarnessEngineError({ operation: "closeSession", detail: "stuck" }))
              : recorded.engine.closeSession(input),
          ),
        ),
    };
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      look = accountOf(BRC).pipe(
        Effect.map((account) => void closedUnder.push(account?.identity?.email)),
        Effect.provideService(AccountRouter, router),
        Effect.orDie,
      );
      yield* confirmedBrc;
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
      // The same person again: nothing changes for the chat.
      yield* confirm(BRC);
      assert.deepStrictEqual(recorded.closed, []);
      // Signed in as somebody else in a terminal, without Resolver's own sign-in.
      yield* (yield* FileSystem.FileSystem).writeFileString(
        `${yield* folder}/.claude.json`,
        JSON.stringify({
          oauthAccount: { emailAddress: "other@example.com", organizationUuid: "org-1" },
        }),
      );
      stuck = true;
      assert.include(yield* refused(confirm(BRC, "other@example.com")), "could not be stopped");
      assert.strictEqual((yield* accountOf(BRC))?.identity?.email, "brc@example.com");
      stuck = false;
      yield* confirm(BRC, "other@example.com");
      assert.deepStrictEqual(recorded.closed, [{ threadId: "t1", force: true }]);
      assert.deepStrictEqual(closedUnder, ["brc@example.com", "brc@example.com"]);
      assert.strictEqual((yield* accountOf(BRC))?.identity?.email, "other@example.com");
    }).pipe(Effect.provide(accountLoginsLayerTest({ engine })));
  });

  it.live("signing in again stops the chats on that login first, and no others", () => {
    const recorded = recordingEngine();
    /** How often `claude` had been called when a chat was stopped. */
    const seen: Array<number> = [];
    let look: Effect.Effect<void> = Effect.void;
    const engine: typeof recorded.engine = {
      ...recorded.engine,
      closeSession: (input) =>
        Effect.suspend(() => look).pipe(Effect.andThen(recorded.engine.closeSession(input))),
    };
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* confirmedBrc;
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
      yield* router.placeThread({ threadId: "t2", needs: chrome("NORD-1") });
      const before = (yield* calls).length;
      const context = yield* Effect.context<FileSystem.FileSystem>();
      const home = yield* testHome;
      look = calls.pipe(
        Effect.map(({ length }) => void seen.push(length)),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provide(context),
      );
      const logins = yield* AccountLogins;
      yield* logins.start({ accountId: BRC, ownerSessionId: "owner", callbackMode: "client" });
      // A queued message must not start the stopped chat again while the sign-in changes, also
      // when another chat's good turn or the owner's click says that the login is fine.
      yield* router.markSignedIn(BRC);
      const during = yield* router
        .placeThread({ threadId: "t1", needs: chrome("BRC-1") })
        .pipe(Effect.flip);
      assert.include(during.message, "The BRC login is being signed in or removed.");
      assert.isFalse(yield* router.mayGoOn("t1"));
      const { flowId, interaction } = yield* loginState(BRC, ({ phase }) => phase === "waiting");
      assert.deepInclude(interaction, { url: SIGN_IN_URL });
      assert.deepStrictEqual(recorded.closed, [{ threadId: "t1", force: true }]);
      assert.deepStrictEqual(seen, [before]);
      assert.include((yield* calls)[before], "auth login");

      // Cancelled, and still signed in as confirmed: the chats may go on.
      yield* logins.cancel({ accountId: BRC, ownerSessionId: "owner", flowId: flowId ?? "" });
      yield* loginState(BRC, ({ phase }) => phase === "cancelled");
      assert.strictEqual((yield* accountOf(BRC))?.meter.status, "usable");
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });

      // Claude Code signs the old account out before it knows the new one.
      yield* logins.start({ accountId: BRC, ownerSessionId: "owner", callbackMode: "client" });
      const again = yield* loginState(BRC, ({ phase }) => phase === "waiting");
      yield* (yield* FileSystem.FileSystem).remove(`${yield* folder}/signed-in`);
      yield* logins.cancel({ accountId: BRC, ownerSessionId: "owner", flowId: again.flowId ?? "" });
      assert.strictEqual((yield* accountOf(BRC))?.meter.status, "needsSignIn");
    }).pipe(Effect.provide(accountLoginsLayerTest({ engine })));
  });

  it.live("a login signed in as someone else is marked and refuses its next chat", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* confirmedBrc;
      yield* signIn(BRC, "other@example.com");
      const error = yield* router
        .placeThread({ threadId: "t1", needs: chrome("BRC-1") })
        .pipe(Effect.flip);
      assert.include(
        error.message,
        "now signed in as other@example.com, not brc@example.com. Nothing ran.",
      );
      // The same person again needs no second "Use it".
      yield* signIn(BRC, "brc@example.com");
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("while a sign-in runs, the login is neither confirmed nor removed", () =>
    Effect.gen(function* () {
      const logins = yield* AccountLogins;
      yield* confirmedBrc;
      yield* logins.start({ accountId: BRC, ownerSessionId: "owner", callbackMode: "client" });
      yield* loginState(BRC, ({ phase }) => phase === "waiting");
      for (const attempt of [confirm(BRC), logins.remove(BRC)]) {
        assert.strictEqual(yield* refused(attempt), "Finish or cancel the sign-in first.");
      }
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("signing in repairs a folder that lost a link, and refuses a broken one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const logins = yield* AccountLogins;
      yield* confirmedBrc;
      const dir = yield* folder;
      yield* fs.remove(`${dir}/hooks`);
      yield* signIn(BRC, "brc@example.com");
      assert.strictEqual(yield* fs.readLink(`${dir}/hooks`), `${yield* testHome}/.claude/hooks`);
      yield* fs.remove(`${dir}/hooks`);
      yield* fs.makeDirectory(`${dir}/hooks`);
      const before = (yield* calls).length;
      const why = yield* refused(
        logins.start({ accountId: BRC, ownerSessionId: "owner", callbackMode: "client" }),
      );
      assert.include(why, "no longer shares your rules (hooks)");
      assert.lengthOf(yield* calls, before);
      assert.strictEqual((yield* accountOf(BRC))?.meter.status, "usable");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("a login added before a restart can still be signed in and confirmed", () =>
    Effect.gen(function* () {
      yield* addBrc;
      yield* Effect.gen(function* () {
        yield* signIn(BRC, "brc@example.com");
        yield* (yield* AccountLogins).confirm({ accountId: BRC, email: "brc@example.com" });
      }).pipe(Effect.provide(Layer.fresh(accountLoginsLayer)));
      assert.strictEqual((yield* accountOf(BRC))?.identity?.email, "brc@example.com");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("another device sees that a sign-in is running, not its link", () =>
    Effect.gen(function* () {
      const logins = yield* AccountLogins;
      yield* addBrc;
      const start = (ownerSessionId: string) =>
        logins.start({ accountId: BRC, ownerSessionId, callbackMode: "client" });
      yield* start("owner");
      yield* loginState(BRC, ({ phase }) => phase === "waiting");
      const other = yield* loginState(BRC, ({ phase }) => phase === "waiting", "phone");
      assert.notInclude(JSON.stringify(other), SIGN_IN_URL);
      assert.isNull(other.flowId);
      yield* start("phone").pipe(Effect.flip);
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("removing is refused while a chat runs, and the login works on", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* confirmedBrc;
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
      recorded.closing.push(false);
      const why = yield* refused((yield* AccountLogins).remove(BRC));
      assert.strictEqual(why, "Chats still run on the BRC login. Stop them first.");
      assert.deepStrictEqual(recorded.closed, [{ threadId: "t1", force: false }]);
      assert.notInclude((yield* calls).join("\n"), "auth logout");
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
    }).pipe(Effect.provide(accountLoginsLayerTest(recorded)));
  });

  it.live("a chat moved elsewhere still counts while its session runs on the login", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const logins = yield* AccountLogins;
      yield* confirmedBrc;
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
      yield* router.setPin("t1", MAIN_ACCOUNT_ID);
      recorded.closing.push(false);
      assert.include(yield* refused(logins.remove(BRC)), "Chats still run on the BRC login.");
      yield* logins.start({ accountId: BRC, ownerSessionId: "owner", callbackMode: "client" });
      yield* loginState(BRC, ({ phase }) => phase === "waiting");
      assert.deepStrictEqual(recorded.closed, [
        { threadId: "t1", force: false },
        { threadId: "t1", force: true },
      ]);
    }).pipe(Effect.provide(accountLoginsLayerTest(recorded)));
  });

  it.live("a removal goes on when the page that asked for it is closed", () => {
    const recorded = recordingEngine();
    const stopping = Deferred.makeUnsafe<void>();
    const goOn = Deferred.makeUnsafe<void>();
    const engine: typeof recorded.engine = {
      ...recorded.engine,
      closeSession: (input) =>
        Deferred.succeed(stopping, undefined).pipe(
          Effect.andThen(Deferred.await(goOn)),
          Effect.andThen(recorded.engine.closeSession(input)),
        ),
    };
    return Effect.gen(function* () {
      const logins = yield* AccountLogins;
      yield* confirmedBrc;
      yield* (yield* AccountRouter).placeThread({ threadId: "t1", needs: chrome("BRC-1") });
      const asked = yield* Effect.forkChild(logins.remove(BRC));
      yield* Deferred.await(stopping);
      yield* Fiber.interrupt(asked);
      const other = yield* (yield* AccountRouter)
        .placeThread({ threadId: "t2", needs: chrome("BRC-2") })
        .pipe(Effect.flip);
      assert.include(other.message, "The BRC login is being signed in or removed.");
      yield* Deferred.succeed(goOn, undefined);
      // Waits for its turn, so the removal has ended one way or the other.
      yield* logins.add({ label: "Next", reservedFor: null });
      assert.isUndefined(yield* accountOf(BRC));
    }).pipe(Effect.provide(accountLoginsLayerTest({ engine })));
  });

  const hostFile = (home: string, browser: string) =>
    `${home}/Library/Application Support/${browser}/NativeMessagingHosts/com.anthropic.claude_code_browser_extension.json`;

  it.live("removing signs out first, never touches ~/.claude, and puts the host files back", () =>
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const fs = yield* FileSystem.FileSystem;
      const home = yield* testHome;
      yield* confirmedBrc;
      const dir = yield* folder;
      yield* fs.writeFileString(`${home}/.claude/skills/mine.md`, "keep");
      const wrapper = `${dir}/chrome/chrome-native-host`;
      const own = "/somewhere/else/chrome-native-host";
      const files = { "Google/Chrome": wrapper, "Arc/User Data": wrapper, Vivaldi: own };
      for (const [browser, target] of Object.entries(files)) {
        const file = hostFile(home, browser);
        yield* fs.makeDirectory(file.slice(0, file.lastIndexOf("/")), { recursive: true });
        yield* fs.writeFileString(file, JSON.stringify({ name: "x", path: target, type: "stdio" }));
      }
      yield* router.placeThread({ threadId: "t1", needs: chrome("BRC-1") });
      yield* (yield* AccountLogins).remove(BRC);

      assert.isTrue((yield* calls).some((call) => call.startsWith(`auth logout  dir=${dir}`)));
      assert.isFalse(yield* fs.exists(`${home}/.claude-logins/brc`));
      assert.strictEqual(yield* fs.readFileString(`${home}/.claude/skills/mine.md`), "keep");
      const paths: Record<string, unknown> = {};
      for (const browser of Object.keys(files)) {
        const text = yield* fs.readFileString(hostFile(home, browser));
        paths[browser] = (JSON.parse(text) as { path: string }).path;
      }
      const main = `${home}/.claude/chrome/chrome-native-host`;
      assert.deepStrictEqual(paths, {
        "Google/Chrome": main,
        "Arc/User Data": main,
        Vivaldi: own,
      });
      assert.isUndefined(yield* accountOf(BRC));
      assert.deepStrictEqual(yield* router.placements(), {});
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("removing a login whose folder became a link leaves what it points to alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* testHome;
      yield* confirmedBrc;
      const dir = yield* folder;
      // The owner's own skills are a link too, as a dotfiles setup makes them.
      yield* fs.remove(`${home}/.claude/skills`, { recursive: true });
      yield* fs.makeDirectory(`${home}/dotfiles`);
      yield* fs.symlink(`${home}/dotfiles`, `${home}/.claude/skills`);
      yield* fs.remove(dir, { recursive: true });
      yield* fs.symlink(`${home}/.claude`, dir);
      // Signing out through that link would sign Main out.
      yield* fs.writeFileString(`${home}/.claude/signed-in`, "claude.ai");
      yield* (yield* AccountLogins).remove(BRC);
      assert.isTrue(yield* fs.exists(`${home}/.claude/signed-in`));
      assert.include((yield* calls).join("\n"), `auth logout  dir=${dir}`);
      assert.strictEqual(yield* fs.readLink(`${home}/.claude/skills`), `${home}/dotfiles`);
      assert.isTrue(yield* fs.exists(`${home}/.claude/settings.json`));
      assert.isFalse(yield* fs.exists(`${home}/.claude-logins/brc`));
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("nothing is signed out or removed through a link in place of the logins' folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* testHome;
      yield* confirmedBrc;
      yield* fs.rename(`${home}/.claude-logins`, `${home}/elsewhere`);
      yield* fs.symlink(`${home}/elsewhere`, `${home}/.claude-logins`);
      const logins = yield* AccountLogins;
      assert.strictEqual(
        yield* refused(logins.remove(BRC)),
        "The folder of your extra logins was replaced by a link. Nothing was removed.",
      );
      assert.notInclude((yield* calls).join("\n"), "auth logout");
      assert.isTrue(yield* fs.exists(`${home}/elsewhere/brc/.claude/signed-in`));
      assert.strictEqual((yield* accountOf(BRC))?.meter.status, "usable");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("a failed sign-out keeps the login, folder and all", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* confirmedBrc;
      const dir = yield* folder;
      yield* fs.writeFileString(`${dir}/refuse-logout`, "");
      const logins = yield* AccountLogins;
      assert.include(yield* refused(logins.remove(BRC)), "could not be signed out");
      assert.isTrue(yield* fs.exists(`${dir}/settings.json`));
      assert.strictEqual((yield* accountOf(BRC))?.meter.status, "usable");
      yield* fs.remove(`${dir}/refuse-logout`);
      yield* logins.remove(BRC);
      assert.isUndefined(yield* accountOf(BRC));
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("a login that was never signed in can be removed", () =>
    Effect.gen(function* () {
      const logins = yield* AccountLogins;
      yield* addBrc;
      yield* logins.remove(BRC);
      assert.isUndefined(yield* accountOf(BRC));
      // Claude Code that says nothing may still hold the sign-in.
      yield* addBrc;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(`${yield* testHome}/claude`, "#!/bin/sh\nexit 1\n");
      assert.include(yield* refused(logins.remove(BRC)), "could not be signed out");
      assert.isTrue(yield* fs.exists(yield* folder));
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );

  it.live("an interrupted removal can be repeated, and a broken folder can be removed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* testHome;
      const logins = yield* AccountLogins;
      yield* confirmedBrc;
      yield* fs.remove(`${home}/.claude-logins/brc`, { recursive: true });
      yield* logins.remove(BRC);
      assert.isUndefined(yield* accountOf(BRC));
      assert.isFalse(yield* fs.exists(`${home}/.claude-logins/brc`));

      yield* confirmedBrc;
      const dir = yield* folder;
      yield* fs.remove(`${dir}/hooks`);
      yield* fs.makeDirectory(`${dir}/hooks`);
      yield* logins.remove(BRC);
      assert.isUndefined(yield* accountOf(BRC));
      assert.isTrue(yield* fs.exists(`${home}/.claude/hooks`));
      assert.include(yield* refused(logins.remove(MAIN_ACCOUNT_ID)), "not an extra login");
    }).pipe(Effect.provide(accountLoginsLayerTest(recordingEngine()))),
  );
});
