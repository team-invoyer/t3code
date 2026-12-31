import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

export type PostState =
  | { readonly kind: "idle" }
  | { readonly kind: "posting" }
  | { readonly kind: "posted" }
  | { readonly kind: "not-confirmed"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

export interface CommentDraft {
  readonly text: string;
  readonly post: PostState;
}

const EMPTY: CommentDraft = { text: "", post: { kind: "idle" } };
const draftsAtom = Atom.make<ReadonlyMap<string, CommentDraft>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("harness-comment-drafts"),
);
const draftOf = Atom.family((key: string) =>
  Atom.writable(
    (get) => get(draftsAtom).get(key) ?? EMPTY,
    (context, draft: CommentDraft) =>
      context.set(draftsAtom, new Map(context.get(draftsAtom)).set(key, draft)),
  ).pipe(Atom.withLabel(`harness-comment-draft:${key}`)),
);

/**
 * A comment goes to the client of one ticket through one computer, so what the owner typed and how
 * its post ended belong to those two, not to the box that happens to be on screen.
 */
export const commentDraftAtom = (environmentId: EnvironmentId, ticket: string) =>
  draftOf(`${environmentId} ${ticket}`);

/** They go with a computer that is removed. */
export const clearCommentDrafts = (
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): void =>
  registry.set(
    draftsAtom,
    new Map([...registry.get(draftsAtom)].filter(([key]) => !key.startsWith(`${environmentId} `))),
  );
