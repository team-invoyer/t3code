import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerTestGit, makeRepositories } from "../projects/repositories.testkit.ts";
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
