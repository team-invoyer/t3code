import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  ensureLinkedHome,
  linkedHomeDir,
  loginSlug,
  ownerMcpServers,
  readLoginIdentity,
  SHARED_FOLDERS,
} from "./linkedHome.ts";

/** A home with a ~/.claude that has settings and some of the shared folders. */
const ownerHome = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "linked-home-" });
  yield* fs.makeDirectory(`${home}/.claude/hooks`, { recursive: true });
  yield* fs.makeDirectory(`${home}/.claude/skills`);
  yield* fs.writeFileString(`${home}/.claude/settings.json`, "{}");
  return home;
});

const brokenEntry = (home: string, slug = "brc") =>
  ensureLinkedHome({ home, slug }).pipe(
    Effect.flip,
    Effect.map((error) => (error._tag === "LinkedHomeBroken" ? error.entry : error._tag)),
  );

describe("ensureLinkedHome", () => {
  it.effect("makes a private folder that links what is shared", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      const dir = yield* ensureLinkedHome({ home, slug: "brc" });
      assert.strictEqual(dir, `${home}/.claude-logins/brc/.claude`);
      assert.strictEqual(dir, linkedHomeDir(home, "brc"));
      for (const folder of [`${home}/.claude-logins`, `${home}/.claude-logins/brc`, dir]) {
        assert.strictEqual((yield* fs.stat(folder)).mode & 0o777, 0o700);
      }
      for (const entry of ["settings.json", ...SHARED_FOLDERS]) {
        assert.strictEqual(yield* fs.readLink(`${dir}/${entry}`), `${home}/.claude/${entry}`);
      }
      assert.strictEqual(yield* fs.readFileString(`${dir}/CLAUDE.md`), "@~/.claude/CLAUDE.md\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Without it the CLI makes a real folder in the login, whose content Main never sees.
  it.effect("makes a missing shared folder in ~/.claude and links it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      assert.isFalse(yield* fs.exists(`${home}/.claude/workflows`));
      const dir = yield* ensureLinkedHome({ home, slug: "brc" });
      assert.deepStrictEqual(yield* fs.readDirectory(`${home}/.claude/workflows`), []);
      yield* fs.writeFileString(`${dir}/workflows/night.md`, "x");
      assert.isTrue(yield* fs.exists(`${home}/.claude/workflows/night.md`));
      yield* fs.remove(`${home}/.claude/workflows`, { recursive: true });
      yield* ensureLinkedHome({ home, slug: "brc" });
      assert.deepStrictEqual(yield* fs.readDirectory(`${dir}/workflows`), []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a second run changes nothing, and adds a link that went missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      const dir = yield* ensureLinkedHome({ home, slug: "brc" });
      const before = (yield* fs.readDirectory(dir)).toSorted();
      yield* ensureLinkedHome({ home, slug: "brc" });
      assert.deepStrictEqual((yield* fs.readDirectory(dir)).toSorted(), before);
      yield* fs.remove(`${dir}/hooks`);
      yield* ensureLinkedHome({ home, slug: "brc" });
      assert.strictEqual(yield* fs.readLink(`${dir}/hooks`), `${home}/.claude/hooks`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("two runs at once both succeed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      const dirs = yield* Effect.all(
        Array.from({ length: 8 }, () => ensureLinkedHome({ home, slug: "brc" })),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(new Set(dirs).size, 1);
      assert.deepStrictEqual(
        (yield* fs.readDirectory(dirs[0]!)).toSorted(),
        ["CLAUDE.md", "settings.json", ...SHARED_FOLDERS].toSorted(),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a link replaced by a file or a real folder, and leaves it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      const dir = yield* ensureLinkedHome({ home, slug: "brc" });
      yield* fs.remove(`${dir}/hooks`);
      yield* fs.writeFileString(`${dir}/hooks`, "mine");
      assert.strictEqual(yield* brokenEntry(home), "hooks");
      assert.strictEqual(yield* fs.readFileString(`${dir}/hooks`), "mine");
      yield* fs.remove(`${dir}/hooks`);
      yield* fs.remove(`${dir}/skills`);
      yield* fs.makeDirectory(`${dir}/skills`);
      // The missing `hooks` is not added either: a refused folder stays as it was found.
      assert.strictEqual(yield* brokenEntry(home), "skills");
      assert.isFalse(yield* fs.exists(`${dir}/hooks`));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a link that points elsewhere, and other rules", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      const dir = yield* ensureLinkedHome({ home, slug: "brc" });
      yield* fs.remove(`${dir}/settings.json`);
      yield* fs.symlink(`${home}/elsewhere.json`, `${dir}/settings.json`);
      assert.strictEqual(yield* brokenEntry(home), "settings.json");
      yield* fs.remove(`${dir}/settings.json`);
      yield* ensureLinkedHome({ home, slug: "brc" });
      yield* fs.writeFileString(`${dir}/CLAUDE.md`, "other rules");
      assert.strictEqual(yield* brokenEntry(home), "CLAUDE.md");
      yield* fs.remove(`${dir}/CLAUDE.md`);
      yield* fs.symlink(`${home}/.claude/settings.json`, `${dir}/CLAUDE.md`);
      assert.strictEqual(yield* brokenEntry(home), "CLAUDE.md");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a folder that is itself a link", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      yield* fs.makeDirectory(`${home}/.claude-logins`);
      yield* fs.makeDirectory(`${home}/other`);
      yield* fs.symlink(`${home}/other`, `${home}/.claude-logins/brc`);
      assert.strictEqual(yield* brokenEntry(home), "brc");
      assert.deepStrictEqual(yield* fs.readDirectory(`${home}/other`), []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses when ~/.claude has no settings.json, and makes nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* ownerHome();
      yield* fs.remove(`${home}/.claude/settings.json`);
      assert.strictEqual(yield* brokenEntry(home), "settings.json");
      assert.isFalse(yield* fs.exists(`${home}/.claude-logins`));
      assert.isFalse(yield* fs.exists(`${home}/.claude/workflows`));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it("a name becomes a plain folder name or nothing", () => {
  assert.deepStrictEqual(
    ["BRC", " BRC 2 ", "../x", "a/b", "", "  ", "-x", "check", "a".repeat(33)].map(loginSlug),
    ["brc", "brc-2", null, null, null, null, null, null, null],
  );
});

it.effect("reads who a login is, and null for a missing or broken file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = `${yield* fs.makeTempDirectoryScoped()}/.claude.json`;
    assert.isNull(yield* readLoginIdentity(file));
    yield* fs.writeFileString(file, "{");
    assert.isNull(yield* readLoginIdentity(file));
    yield* fs.writeFileString(file, "{}");
    assert.isNull(yield* readLoginIdentity(file));
    yield* fs.writeFileString(
      file,
      `{"oauthAccount":{"emailAddress":" brc@example.com ","organizationUuid":""},"mcpServers":[]}`,
    );
    assert.deepStrictEqual(yield* readLoginIdentity(file), {
      email: "brc@example.com",
      organizationId: null,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("lists the owner's MCP servers and skips an entry that is none", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    assert.deepStrictEqual(yield* ownerMcpServers(home), {});
    const servers = {
      paper: { command: "paper-mcp", args: ["--stdio"] },
      docs: { type: "http", url: "https://docs.example" },
    };
    yield* fs.writeFileString(
      `${home}/.claude.json`,
      JSON.stringify({ mcpServers: { ...servers, odd: 1, empty: {}, none: null } }),
    );
    assert.deepEqual<unknown>(yield* ownerMcpServers(home), servers);
    yield* fs.writeFileString(`${home}/.claude.json`, "not json");
    assert.deepStrictEqual(yield* ownerMcpServers(home), {});
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
