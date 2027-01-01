// oxlint-disable effecttsgo/node-builtin-import -- reads and runs the owner's gate script directly
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { RepositoryIdentityResolver } from "../../project/RepositoryIdentityResolver.ts";
import { ProjectRepositories } from "../projects/ProjectRepositories.ts";
import { layerTestGit, makeRepositories } from "../projects/repositories.testkit.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { BaseChanges, layer } from "./BaseChanges.ts";
import { RISK_WORDS, riskReasons } from "./changedFiles.ts";

/** `shop/api` at team/api with a ticket's branch, and `shop/web` at team/web beside it. */
const setup = Effect.gen(function* () {
  const made = yield* makeRepositories;
  const { cloned, commit, path, run, tmp } = made;
  const api = yield* cloned("shop/api");
  const web = yield* cloned("shop/web");
  yield* run(api, "switch", "-c", "feature/ABC-160");
  yield* commit(api, "menu.ts");
  const headSha = yield* commit(api, "search.ts");
  const names = new Map([
    [api, "github.com/team/api"],
    [web, "github.com/team/web"],
    // A project can be a folder inside a repository.
    [path.join(api, "shop"), "github.com/team/shop"],
  ]);
  /** The ticket's copies: a worktree each, where agents work. Without one, the main folder. */
  const copies = new Map<string, string>();
  /** The main folders of the ticket's own copies, and the project's when it is a repository. */
  const own = { mains: [web, api], main: null as string | null, known: [web, api] };
  const context = yield* Layer.build(
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(RepositoryIdentityResolver, {
            resolve: (cwd: string) =>
              Effect.sync(() => {
                const canonicalKey = names.get(cwd);
                return canonicalKey === undefined
                  ? null
                  : { canonicalKey, locator: { remoteName: "origin" } };
              }),
          } as never),
          Layer.succeed(TicketCopies, {
            list: () =>
              Effect.succeed(
                own.mains.map((folder) => ({
                  repository: { name: path.basename(folder), folder },
                  path: copies.get(folder) ?? folder,
                })),
              ),
          } as never),
          Layer.succeed(ProjectRepositories, {
            mainFolder: () => Effect.sync(() => own.main),
            list: () =>
              Effect.sync(() =>
                own.known.map((folder) => ({ name: path.basename(folder), folder })),
              ),
          } as never),
        ),
      ),
    ),
  );
  const review = (
    tree: string,
    commit: string,
    repository: Parameters<BaseChanges["Service"]["review"]>[0]["repository"] = {
      host: "github.com",
      repository: "Team/api",
    },
  ) =>
    Effect.service(BaseChanges).pipe(
      Effect.flatMap((changes) =>
        changes.review({
          threadId: ThreadId.make("thread:ticket"),
          projectId: ProjectId.make("project:shop"),
          repository,
          tree,
          commit,
        }),
      ),
      Effect.provide(context),
    );
  const compared = (over: Partial<Parameters<BaseChanges["Service"]["compare"]>[0]> = {}) =>
    Effect.service(BaseChanges).pipe(
      Effect.flatMap((changes) =>
        changes.compare({
          threadId: ThreadId.make("thread:ticket"),
          projectId: ProjectId.make("project:shop"),
          host: "github.com",
          repository: "Team/api",
          baseBranch: "main",
          headBranch: "feature/ABC-160",
          headSha,
          ...over,
        }),
      ),
      Effect.provide(context),
    );
  const compare = (...over: Parameters<typeof compared>) =>
    Effect.map(compared(...over), ({ isSameSince: _isSameSince, ...files }) => files);
  const isSameSince = (seen: string) =>
    Effect.flatMap(compared(), (files) => files.isSameSince(seen));
  const tree = yield* run(api, "rev-parse", `${headSha}^{tree}`);
  /** Puts the ticket's branch into a copy of its own, as the app does. */
  const copied = Effect.fnUntraced(function* () {
    const copy = path.join(tmp, "ABC-160", "api");
    yield* run(api, "switch", "main");
    yield* run(api, "worktree", "add", copy, "feature/ABC-160");
    names.set(copy, "github.com/team/api");
    copies.set(api, copy);
    return copy;
  });
  return { ...made, api, web, headSha, tree, compare, isSameSince, copied, review, own, names };
});

/** Why a changed file is risky: said here, so that it holds on a computer without the gate too. */
const JUDGED: Readonly<Record<string, ReadonlyArray<string>>> = {
  "src/menu.ts": [],
  "README.md": [],
  "src/cart.test.ts": [],
  ".github/workflows/ci.yml": [],
  "src/Login.php": ["sign-in"],
  "src/author.ts": ["sign-in"],
  "app/Policies/OrderPolicy.php": ["permissions"],
  "database/migrations/1_roles.php": ["database change", "permissions"],
  "db/seed.sql": ["database change"],
  "src/checkout/Refund.ts": ["payments"],
  // The name of a test, a document or somebody else's code hides nothing.
  "database/migrations/1_add_notes.test.php": ["database change"],
  "docs/api/login.php": ["sign-in"],
  "tests/refund.json": ["payments"],
  "vendor/lib/docs/payment.php": ["payments"],
};

it.each(Object.entries(JUDGED))("judges a changed %s", (file, risks) => {
  assert.deepStrictEqual(
    riskReasons([file]),
    risks.map((risk) => `${risk} (${file})`),
  );
});

const COMPARE = `
import json, os, sys
sys.path.insert(0, os.path.dirname(sys.argv[1]))
import smoke_gate as gate
print(json.dumps({"words": list(gate.RISK_WORDS.items()), "risks": [gate.risk_reasons([p]) for p in json.load(sys.stdin)]}))
`;
/** The owner's gate on this computer. */
const GATE =
  process.env.HARNESS_OWNER_GATE ??
  NodePath.join(NodeOS.homedir(), ".claude", "hooks", "smoke_gate.py");

it.skipIf(!NodeFS.existsSync(GATE))(
  "the owner's gate and Resolver judge a changed file alike",
  () => {
    const said = JSON.parse(
      // `-B`: nothing is written beside the owner's hooks.
      NodeChildProcess.execFileSync("python3", ["-B", "-c", COMPARE, GATE], {
        encoding: "utf8",
        input: JSON.stringify(Object.keys(JUDGED)),
      }),
    );
    assert.deepStrictEqual(said, {
      words: Object.entries(RISK_WORDS),
      risks: Object.keys(JUDGED).map((path) => riskReasons([path])),
    });
  },
);

const KEEP = `
import os, sys
sys.path.insert(0, os.path.dirname(sys.argv[1]))
import smoke_gate as gate
gate.record_reviewed(
    sys.argv[2], "ABC-160", "0a1b2c3d", sys.argv[3], "clear", base=sys.argv[3], aside=["1-0123abcd"]
)
`;
const keepsReviews =
  NodeFS.existsSync(GATE) &&
  /def record_reviewed\(.*\bbase, aside\b/u.test(NodeFS.readFileSync(GATE, "utf8"));

describe("what the owner's gate keeps of a security review", () => {
  it.live("counts only for the very content it was written for", () =>
    Effect.gen(function* () {
      const { api, fileSystem, headSha, path, review, tree } = yield* setup;
      assert.isNull(yield* review(tree, headSha), "nobody reviewed it");
      const folder = path.join(api, ".git", "smoke-gate");
      yield* fileSystem.makeDirectory(folder);
      const kept = {
        tree,
        kind: "security",
        created: "2026-12-22T10:30:00+00:00",
        branch: "feature/ABC-160",
        head: headSha,
        ticket: "ABC-160",
        note: "",
        flow: 2,
        run: "0a1b2c3d",
        commit: headSha,
        state: "clear",
        base: "d".repeat(40),
        aside: ["1-0123abcd"],
      };
      const write = (text: string) =>
        fileSystem.writeFileString(path.join(folder, `${tree}.security.json`), text);
      yield* write(JSON.stringify(kept));
      assert.deepStrictEqual(yield* review(tree, headSha), {
        state: "clear",
        run: "0a1b2c3d",
        base: "d".repeat(40),
        aside: ["1-0123abcd"],
      });
      const other = "c".repeat(40);
      assert.isNull(yield* review(tree, other), "another commit with the same content");
      assert.isNull(yield* review(other, headSha), "another content");
      for (const wrong of [
        { ...kept, tree: other },
        { ...kept, kind: "pass" },
        { ...kept, flow: 1 },
        { ...kept, state: "fine" },
        { ...kept, aside: null },
        // An older gate did not keep what the review was compared with.
        { ...kept, base: undefined },
        { ...kept, base: "--output=here" },
      ]) {
        yield* write(JSON.stringify(wrong));
        assert.isNull(yield* review(tree, headSha), JSON.stringify(wrong));
      }
      yield* write(JSON.stringify(kept).slice(0, 40));
      assert.isNull(yield* review(tree, headSha), "half written");
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("counts only in the pull request's own repository, and no search finds another", () =>
    Effect.gen(function* () {
      const { api, cloned, compare, fileSystem, headSha, names, own, path, review, tree, web } =
        yield* setup;
      const clear = { state: "clear", run: "0a1b2c3d", base: "d".repeat(40), aside: [] };
      const mark = Effect.fnUntraced(function* (folder: string, by: string) {
        const marks = path.join(folder, ".git", "smoke-gate");
        yield* fileSystem.makeDirectory(marks, { recursive: true });
        const kept = { ...clear, aside: [by], kind: "security", flow: 2, tree, commit: headSha };
        yield* fileSystem.writeFileString(
          path.join(marks, `${tree}.security.json`),
          JSON.stringify(kept),
        );
      });
      const by = (...where: Parameters<typeof review>) =>
        Effect.map(review(...where), (found) => found?.aside[0]);
      // The project's folder has it, and it says that it is the same one.
      const made = yield* cloned("shop/made");
      names.set(made, "github.com/team/api");
      yield* mark(made, "made");
      yield* mark(web, "web");
      assert.isUndefined(yield* by(tree, headSha));
      own.mains = [made, web, api];
      assert.isUndefined(yield* by(tree, headSha), "the owner did not add it");
      yield* mark(api, "api");
      assert.strictEqual(yield* by(tree, headSha), "api");
      const TWICE =
        "api and made have the same address, github.com/team/api. No security review counts until only one has it.";
      own.known = [web, api, made];
      assert.strictEqual((yield* Effect.flip(review(tree, headSha))).message, TWICE);
      assert.strictEqual((yield* Effect.flip(review(tree, headSha, null))).message, TWICE);
      assert.strictEqual((yield* Effect.flip(compare())).message, TWICE);
      own.known = [web, api];
      own.mains = [];
      assert.isUndefined(yield* by(tree, headSha), "no copy, and the project is no repository");
      own.main = api;
      assert.strictEqual(yield* by(tree, headSha), "api", "the project itself is that one");
      own.main = web;
      assert.isUndefined(yield* by(tree, headSha), "it is another one");
      // A project without pull requests: its chat pushes by itself.
      assert.strictEqual(yield* by(tree, headSha, null), "web");
      own.mains = [api];
      own.main = null;
      assert.strictEqual(yield* by(tree, headSha, null), "api");
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live.skipIf(!keepsReviews)("is read as the gate itself writes it from a ticket's copy", () =>
    Effect.gen(function* () {
      const { copied, headSha, review, tree } = yield* setup;
      const copy = yield* copied();
      yield* Effect.sync(() =>
        NodeChildProcess.execFileSync("python3", ["-B", "-c", KEEP, GATE, copy, headSha]),
      );
      assert.deepStrictEqual(yield* review(tree, headSha), {
        state: "clear",
        run: "0a1b2c3d",
        base: headSha,
        aside: ["1-0123abcd"],
      });
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );
});

describe("what changed on the branch a pull request goes into", () => {
  it.live("names the files both sides changed, as the host has them now", () =>
    Effect.gen(function* () {
      const { compare, publish, tree } = yield* setup;
      assert.deepStrictEqual(yield* compare(), { tree, onBoth: [], risks: [] });
      // Nobody fetched these.
      yield* publish("shop/api", "prices.ts");
      assert.deepStrictEqual((yield* compare()).onBoth, []);
      yield* publish("shop/api", "menu.ts");
      assert.deepStrictEqual((yield* compare()).onBoth, ["menu.ts"]);
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("knows whether a review was compared with an earlier state of the same base", () =>
    Effect.gen(function* () {
      const { api, headSha, isSameSince: holds, publish, run } = yield* setup;
      const before = yield* run(api, "rev-parse", "origin/main");
      assert.isTrue(yield* holds(before));
      const search = yield* publish("shop/api", "search.ts");
      const hours = yield* publish("shop/api", "hours.ts");
      const prices = yield* publish("shop/api", "prices.ts");
      assert.isTrue(yield* holds(prices), "what stands there now");
      assert.isTrue(yield* holds(hours), "only another file changed since");
      assert.isTrue(yield* holds(search));
      assert.isFalse(yield* holds(before), "a file of the pull request changed since");
      const elsewhere = yield* publish("shop/api", "banner.ts", "release");
      yield* run(api, "fetch", "origin", "release");
      assert.isFalse(yield* holds(elsewhere), "it stands on another branch");
      assert.isFalse(yield* holds(headSha));
      assert.isFalse(yield* holds("d".repeat(40)), "nobody here has it");
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("knows a file that one side moved away by its old name too", () =>
    Effect.gen(function* () {
      const { api, commit, compare, publish, run } = yield* setup;
      yield* publish("shop/api", "prices.ts");
      yield* run(api, "pull", "--no-rebase", "--no-edit", "origin", "main");
      yield* run(api, "mv", "prices.ts", "price-list.ts");
      const headSha = yield* commit(api, "other.ts");
      yield* publish("shop/api", "prices.ts", "main", "another text\n");
      assert.deepStrictEqual((yield* compare({ headSha })).onBoth, ["prices.ts"]);
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("compares a head commit that another computer pushed and nobody fetched here", () =>
    Effect.gen(function* () {
      const { compare, commit, path, publish, run, tmp } = yield* setup;
      const publisher = path.join(tmp, "publishers", "api");
      yield* run(publisher, "switch", "-c", "feature/ABC-161");
      const headSha = yield* commit(publisher, "cart.ts");
      yield* run(publisher, "push", "origin", "HEAD");
      yield* run(publisher, "switch", "main");
      const tree = yield* run(publisher, "rev-parse", `${headSha}^{tree}`);
      yield* publish("shop/api", "prices.ts");
      const compared = compare({ headSha, headBranch: "feature/ABC-161" });
      assert.deepStrictEqual(yield* compared, { tree, onBoth: [], risks: [] });
      yield* publish("shop/api", "cart.ts");
      assert.deepStrictEqual((yield* compared).onBoth, ["cart.ts"]);
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("leaves every branch, the working copy and what was fetched before as they are", () =>
    Effect.gen(function* () {
      const { api, compare, fileSystem, path, publish, run, web } = yield* setup;
      const standing = Effect.fnUntraced(function* () {
        const refs = yield* run(api, "for-each-ref", "--format=%(refname) %(objectname)");
        return [
          refs.split("\n").filter((ref) => !ref.startsWith("refs/remotes/")),
          yield* run(api, "symbolic-ref", "HEAD"),
          yield* run(api, "status", "--porcelain"),
          yield* fileSystem.exists(path.join(api, ".git", "FETCH_HEAD")),
          yield* run(web, "for-each-ref"),
        ];
      });
      yield* fileSystem.writeFileString(path.join(api, "menu.ts"), "not committed yet");
      const before = yield* standing();
      yield* publish("shop/api", "menu.ts", "main", "theirs\n");
      assert.deepStrictEqual((yield* compare()).onBoth, ["menu.ts"]);
      assert.deepStrictEqual(yield* standing(), before);
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("counts every file both sides changed, wherever it lies and whatever its name", () =>
    Effect.gen(function* () {
      const { api, commit, compare, own, path, publish } = yield* setup;
      const files = [
        "README.md",
        "docs/plan.html",
        "shop/tests/cart.php",
        "src/docs/notes.txt",
        "src/tests/CartTest.php",
        "vendor/lib/tests/run.php",
        "LICENSE.txt",
        "src/cart.test.ts",
        "src/cart.snap",
        "src/docs/page.php",
        "own/tests/pay.php",
        "src/tests/settings.inc",
        "src/docs/.htaccess",
        "src/docs/.user.ini",
        ".github/ci.yml",
        "src/latest/cart.ts",
        "src/cart.mdx",
      ];
      let headSha = "";
      for (const file of files) {
        headSha = yield* commit(api, file, `ours ${file}\n`);
        yield* publish("shop/api", file, "main", `theirs ${file}\n`);
      }
      assert.sameMembers([...(yield* compare({ headSha })).onBoth], files);
      own.main = path.join(api, "shop");
      const inside = { headSha, repository: "team/shop" };
      assert.sameMembers([...(yield* compare(inside)).onBoth], files);
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("says what is risky about the change, whatever its test says", () =>
    Effect.gen(function* () {
      const { api, commit, compare, publish, run } = yield* setup;
      assert.deepStrictEqual((yield* compare()).risks, []);
      // Somebody else's change is not this one's risk.
      yield* publish("shop/api", "src/login.ts");
      yield* run(api, "mv", "menu.ts", "Billing.ts");
      yield* commit(api, "src/refund.ts");
      // A test or a document by its name counts too.
      yield* commit(api, "tests/login.php");
      const headSha = yield* commit(api, "database/migrations/1_roles.test.php");
      assert.sameMembers(
        [...(yield* compare({ headSha })).risks],
        [
          "payments (Billing.ts)",
          "database change (database/migrations/1_roles.test.php)",
          "permissions (database/migrations/1_roles.test.php)",
          "sign-in (tests/login.php)",
        ],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("is not known when the host can't be read or no folder has the repository", () =>
    Effect.gen(function* () {
      const { compare, fileSystem, originOf } = yield* setup;
      yield* Effect.flip(compare({ repository: "team/other" }));
      yield* Effect.flip(compare({ headSha: "0".repeat(40) }));
      yield* fileSystem.remove(originOf("shop/api"), { recursive: true });
      yield* Effect.flip(compare());
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live.each(["core.fsmonitor", "remote.origin.uploadpack"])(
    "runs nothing that a copy's own settings name as %s",
    (setting) =>
      Effect.gen(function* () {
        const { api, compare, copied, fileSystem, path, publish, run, tmp, tree } = yield* setup;
        const copy = yield* copied();
        const ran = path.join(tmp, "ran");
        const program = path.join(tmp, "program");
        yield* fileSystem.writeFileString(
          program,
          `#!/bin/sh\ntouch '${ran}'\nexec git upload-pack "$@"\n`,
        );
        yield* fileSystem.chmod(program, 0o755);
        yield* run(api, "config", "extensions.worktreeConfig", "true");
        yield* run(copy, "config", "--worktree", setting, program);
        yield* publish("shop/api", "menu.ts", "main", "theirs\n");
        assert.deepStrictEqual(yield* compare(), { tree, onBoth: ["menu.ts"], risks: [] });
        assert.isFalse(yield* fileSystem.exists(ran));
      }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );

  it.live("tells the commit's own content, whatever stands in for it locally", () =>
    Effect.gen(function* () {
      const { api, compare, commit, headSha, run, tree } = yield* setup;
      const other = yield* commit(api, "untested.ts");
      yield* run(api, "replace", headSha, other);
      assert.strictEqual((yield* compare()).tree, tree);
    }).pipe(Effect.scoped, Effect.provide(layerTestGit)),
  );
});
