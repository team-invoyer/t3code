import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, useMessages } from "gt-react-native";
import { use } from "react";

interface Draft {
  readonly text: string;
  readonly posting: boolean;
  /** How the last post ended, unless well. */
  readonly note: string | null;
}
const EMPTY: Draft = { text: "", posting: false, note: null };

/** By computer and ticket: a text goes only where it was written for, whatever is on screen by then. */
const draftsAtom = Atom.make<ReadonlyMap<string, Draft>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:harness:comment-drafts"),
);
const keyOf = (environmentId: EnvironmentId, code: string) => `${environmentId} ${code}`;

/** Forgets what was written for a computer that is removed. */
export function clearClientComments(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): void {
  const others = [...registry.get(draftsAtom)].filter(
    ([key]) => !key.startsWith(keyOf(environmentId, "")),
  );
  registry.set(draftsAtom, new Map(others));
}

/** A comment the client can read. One that may have been posted is never offered a second time. */
export function useClientComment(
  ticket: {
    /** The ticket's own computer. */
    readonly environmentId: EnvironmentId;
    readonly code: string;
  },
  from: {
    readonly canPost: boolean;
    readonly postComment: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly code: string; readonly text: string };
    }) => Promise<AtomCommandResult<TicketWriteResult, unknown>>;
    readonly onPosted: () => void;
    /** Reads the comments again. */
    readonly reread: () => void;
  },
) {
  const m = useMessages();
  const registry = use(RegistryContext);
  const { environmentId, code } = ticket;
  const key = keyOf(environmentId, code);
  const draft = useAtomValue(draftsAtom, (drafts) => drafts.get(key) ?? EMPTY);
  const read = () => registry.get(draftsAtom).get(key) ?? EMPTY;
  const write = (next: Draft) =>
    registry.set(draftsAtom, new Map(registry.get(draftsAtom)).set(key, next));

  const post = () => {
    const now = read();
    const text = now.text.trim();
    if (now.posting || text === "" || !from.canPost) return;
    write({ ...EMPTY, text: now.text, posting: true });
    const settle = (result: AtomCommandResult<TicketWriteResult, unknown>) => {
      // Its computer was removed meanwhile, and the text with it.
      if (!read().posting) return;
      if (result._tag === "Failure" && !isAtomCommandOutcomeUnknown(result)) {
        const reason = atomCommandFailureMessage(result, m);
        write({
          text: now.text,
          posting: false,
          note: m(msg`Not posted: ${{ reason }}`),
        });
        return;
      }
      from.reread();
      if (result._tag === "Success" && result.value.outcome === "confirmed") {
        write(EMPTY);
        from.onPosted();
        return;
      }
      const reason =
        result._tag === "Success" ? result.value.message : m(msg("No usable answer came back."));
      write({
        ...EMPTY,
        note: m(msg`Not confirmed: ${{ reason }} Check Invoyer before posting again.`),
      });
    };
    void from
      .postComment({ environmentId, input: { code, text } })
      .then(settle, (defect: unknown) => settle(AsyncResult.failure(Cause.die(defect))));
  };

  return {
    text: draft.text,
    setText: (text: string) => {
      if (!read().posting) write({ ...EMPTY, text });
    },
    posting: draft.posting,
    note: draft.note,
    /** Null while there is nothing to post, or no way to. */
    post: from.canPost && !draft.posting && draft.text.trim() !== "" ? post : null,
  };
}
