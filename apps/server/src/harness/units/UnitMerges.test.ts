import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerTestGit, makeFetching, makeRepositories } from "../projects/repositories.testkit.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as UnitMerges from "./UnitMerges.ts";

it.live("a unit's branch counts as merged only when it had something to merge", () =>
  Effect.gen(function* () {
    const { cloned, commit, run } = yield* makeRepositories;
    const { merged } = yield* UnitMerges.UnitMerges;
    const folder = yield* cloned("shop");
    yield* run(folder, "switch", "-c", "feature/ABC-1");
    const unit = `${folder}-unit`;
    yield* run(folder, "worktree", "add", "-b", "unit/one", unit, "HEAD");
    assert.isFalse(yield* merged(folder, "unit/one"), "it did nothing yet");

    // The ticket goes on, and the unit only follows it.
    yield* commit(folder, "ticket.txt");
    assert.isFalse(yield* merged(folder, "unit/one"));
    yield* run(unit, "merge", "--ff-only", "feature/ABC-1");
    assert.isFalse(yield* merged(folder, "unit/one"));
    yield* run(unit, "reset", "--hard", "HEAD");
    assert.isFalse(yield* merged(folder, "unit/one"));

    yield* commit(unit, "unit.txt");
    assert.isFalse(yield* merged(folder, "unit/one"), "it is not in the ticket's branch");
    yield* run(folder, "merge", "--ff-only", "unit/one");
    assert.isTrue(yield* merged(folder, "unit/one"));

    yield* run(folder, "branch", "unit/two");
    yield* run(folder, "switch", "unit/two");
    yield* commit(folder, "two.txt");
    yield* run(folder, "switch", "feature/ABC-1");
    yield* commit(folder, "more.txt");
    yield* run(folder, "merge", "--no-ff", "--no-edit", "unit/two");
    assert.isTrue(yield* merged(folder, "unit/two"));

    // Without its history nobody can say so.
    yield* run(folder, "reflog", "expire", "--expire=all", "unit/two");
    assert.isFalse(yield* merged(folder, "unit/two"));
  }).pipe(Effect.scoped, Effect.provide(UnitMerges.layer.pipe(Layer.provideMerge(layerTestGit)))),
);

it.live("a branch others build on is never one that can go", () =>
  Effect.gen(function* () {
    const { cloned, commit, run } = yield* makeRepositories;
    const { canGo, merged } = yield* UnitMerges.UnitMerges;
    const folder = yield* cloned("shop", "next");
    // The project's folder stands on it, and the ticket works in a copy beside it.
    yield* run(folder, "switch", "-c", "customer/base");
    yield* commit(folder, "base.txt");
    const copy = `${folder}-copy`;
    yield* run(folder, "worktree", "add", "-b", "feature/ABC-1", copy, "HEAD");
    const others = ["next", "main", "master", "production", "develop", "staging", "release/2.1"];
    for (const branch of others.slice(1)) yield* run(folder, "branch", branch);
    for (const branch of [...others, "customer/base"]) {
      assert.isFalse(yield* canGo(copy, branch), branch);
    }
    yield* run(copy, "switch", "-c", "unit/one");
    yield* commit(copy, "unit.txt");
    yield* run(copy, "switch", "feature/ABC-1");
    yield* run(copy, "merge", "--ff-only", "unit/one");
    assert.isTrue(yield* canGo(copy, "unit/one"));
    assert.isFalse(yield* canGo(`${folder}-gone`, "unit/one"), "nobody can say so");
    // Asked to delete one, the server's git refuses too.
    const git = yield* GitVcsDriver.GitVcsDriver;
    for (const refName of others) {
      const refused = yield* Effect.flip(
        git.deleteLocalBranch({ cwd: copy, refName, force: true }),
      );
      assert.include(refused.message, `${refName} is a branch that others build on`);
    }
    yield* git.deleteLocalBranch({ cwd: copy, refName: "unit/one", force: true });
    const left = yield* run(copy, "branch", "--format=%(refname:short)");
    assert.includeMembers(left.split("\n"), others);
    assert.notInclude(left, "unit/one");
    // What a sub-session did on such a branch still counts as merged.
    assert.isTrue(yield* merged(copy, "customer/base"));
  }).pipe(Effect.scoped, Effect.provide(UnitMerges.layer.pipe(Layer.provideMerge(layerTestGit)))),
);

it.live("looking at a folder that is another repository by now starts no program of its own", () =>
  Effect.gen(function* () {
    const made = yield* makeRepositories;
    const { merged } = yield* UnitMerges.UnitMerges;
    const folder = `${made.tmp}/ticket`;
    const ran = yield* makeFetching(made, folder);
    assert.isFalse(yield* merged(folder, "other"));
    assert.isFalse(yield* made.fileSystem.exists(ran));
  }).pipe(Effect.scoped, Effect.provide(UnitMerges.layer.pipe(Layer.provideMerge(layerTestGit)))),
);
