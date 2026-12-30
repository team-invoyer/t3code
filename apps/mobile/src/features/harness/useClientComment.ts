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
import { msg, useMessages } from "gt-react-native";
import { use } from "react";

interface Draft {
  readonly text: string;
  readonly posting: boolean;
  /** How the last post ended, unless well. */
  readonly note: string | null;
}
const EMPTY: Draft = { text: "", posting: false, note: null };

/** By ticket code: a comment goes to one ticket's client, whatever is on screen by then. */
const draftAtom = Atom.family((code: string) =>
  Atom.make(EMPTY).pipe(Atom.keepAlive, Atom.withLabel(`mobile:harness:comment-draft:${code}`)),
);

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
  const atom = draftAtom(code);
  const draft = useAtomValue(atom);

  const post = () => {
    const now = registry.get(atom);
    const text = now.text.trim();
    if (now.posting || text === "" || !from.canPost) return;
    registry.set(atom, { ...EMPTY, text: now.text, posting: true });
    const settle = (result: AtomCommandResult<TicketWriteResult, unknown>) => {
      if (result._tag === "Failure" && !isAtomCommandOutcomeUnknown(result)) {
        const reason = atomCommandFailureMessage(result, m);
        registry.set(atom, {
          text: now.text,
          posting: false,
          note: m(msg`Not posted: ${{ reason }}`),
        });
        return;
      }
      from.reread();
      if (result._tag === "Success" && result.value.outcome === "confirmed") {
        registry.set(atom, EMPTY);
        from.onPosted();
        return;
      }
      const reason =
        result._tag === "Success" ? result.value.message : m(msg("No usable answer came back."));
      registry.set(atom, {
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
      if (!registry.get(atom).posting) registry.set(atom, { ...EMPTY, text });
    },
    posting: draft.posting,
    note: draft.note,
    /** Null while there is nothing to post, or no way to. */
    post: from.canPost && !draft.posting && draft.text.trim() !== "" ? post : null,
  };
}
