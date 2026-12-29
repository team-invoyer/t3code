import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { HarnessEngine } from "../units/HarnessEngine.ts";

/** The chat can't come back to its folder. */
export class GoneBranchError extends Schema.TaggedError<GoneBranchError>()("GoneBranchError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

/**
 * Asked by T3's restore for a copy in a folder of several repositories whose branch is neither
 * here nor on the remote. Done: the chat goes on without the copy. Failed: it does not come back.
 * `null`, as in T3 alone, starts the branch anew from what the main folder has checked out, which
 * in Resolver is often another ticket's unfinished work.
 */
export class GoneBranch extends Context.Reference<
  | ((input: {
      readonly threadId: ThreadId;
      readonly branch: string;
      /** The copy's place in the folder, which is its repository's name. */
      readonly name: string;
    }) => Effect.Effect<void, GoneBranchError>)
  | null
>("t3/harness/repositories/goneBranch/GoneBranch", { defaultValue: () => null }) {}

/** The ticket's chat can take the repository in again; a sub-session can't, and has no other copy. */
export const layer = Layer.effect(
  GoneBranch,
  Effect.gen(function* () {
    const engine = yield* HarnessEngine;
    return Effect.fn("HarnessRepositories.goneBranch")(function* ({ threadId, branch, name }) {
      const folder = yield* engine
        .ticketFolder(threadId)
        .pipe(Effect.mapError((cause) => new GoneBranchError({ detail: cause.message, cause })));
      if (folder === null || folder.ownCopies.length === 0) return;
      return yield* new GoneBranchError({
        detail: `The branch ${branch} of ${name} is gone, so this session's copy can't come back. Start a new session.`,
      });
    });
  }),
);
