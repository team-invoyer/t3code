import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { threadKey } from "../state/entities.ts";
import { type EnvironmentThreadShell, threadRuntimeIsActive } from "../state/models.ts";

/** A message that a chat has not begun with after so long may never start: the owner can ask again. */
const ASKED = "1 minute";

/** In place of the time since when a chat rests. */
const WORKING = "working";
/** A limit or an outage holds it: what it was told still waits. */
const HELD = "held";

/** Since when a chat rests. Where its server tells no next step, the chat's own runs say it. */
function restsOf(
  step: { readonly step: Pick<HarnessChatStep["step"], "kind">; readonly since: string } | null,
  chat: Pick<EnvironmentThreadShell, "latestRun" | "runtime"> | null,
): string {
  if (step !== null) {
    const { kind } = step.step;
    return kind === "working" ? WORKING : kind === "held" ? HELD : step.since;
  }
  return threadRuntimeIsActive(chat?.runtime) ? WORKING : (chat?.latestRun?.completedAt ?? "");
}

/**
 * `sent`: a fixed text that has the chat ask; `remark`: the owner's own words. `refused`: it did
 * not arrive. An answer that was lost leaves it at the first of them.
 */
export type TellWord = "sent" | "remark" | "told" | "refused";

export interface Asked {
  /** The chat was told something here and has not rested since: it needs no second press. */
  readonly isAsked: boolean;
  /** What it was told are the owner's own words: then it was asked nothing. */
  readonly isRemark: boolean;
  /** Another value once the chat has worked: whatever was said about the last press is over. */
  readonly rests: string;
}
interface Noted extends Asked {
  /** Where the chat stood when something was sent to it, and whether it surely arrived. */
  readonly note: {
    readonly press: number;
    readonly at: string;
    readonly arrived: boolean;
    readonly isRemark: boolean;
  } | null;
}

function askedOf(before: Noted["note"], rests: string, isLate: (press: number) => boolean): Noted {
  const isOver = rests !== WORKING && rests !== HELD && rests !== before?.at;
  const note = isOver ? null : before;
  // When the answer was lost, a chat that works counts as told.
  const isAsked = note !== null && (rests === WORKING || (note.arrived && !isLate(note.press)));
  return { note, isAsked, isRemark: isAsked && note.isRemark, rests };
}

/**
 * For each chat whether it was asked to go live, or to ask again, and is at it. One for all places
 * that offer it, as the message can outlive the screen that sent it.
 */
export function createAskedAtoms(from: {
  readonly chatStepAtom: (key: string) => Atom.Atom<HarnessChatStep | null>;
  readonly shellAtom: (key: string) => Atom.Atom<EnvironmentThreadShell | null>;
}): (chat: ScopedThreadRef) => Atom.Writable<Asked, TellWord> {
  const askedAtom = Atom.family((key: string) => {
    const restsAtom = Atom.make((get) =>
      restsOf(get(from.chatStepAtom(key)), get(from.shellAtom(key))),
    ).pipe(Atom.withLabel(`harness:rests:${key}`));
    let presses = 0;
    const lateAtom = Atom.family((_press: number) => Atom.make(Effect.sleep(ASKED)));
    // Labelled here: a copy made later would not be the one it reads itself from.
    const atom: Atom.Writable<Noted, TellWord> = Atom.writable<Noted, TellWord>(
      (get) =>
        askedOf(Option.getOrNull(get.self<Noted>())?.note ?? null, get(restsAtom), (press) =>
          AsyncResult.isSuccess(get(lateAtom(press))),
        ),
      (context, word) => {
        const { note: before, rests } = context.get(atom);
        const note =
          word === "sent" || word === "remark"
            ? { press: (presses += 1), at: rests, arrived: false, isRemark: word === "remark" }
            : word === "told" && before !== null
              ? { ...before, arrived: true }
              : null;
        context.setSelf(askedOf(note, rests, () => false));
        // Reads itself once more, now with the time that runs.
        context.refreshSelf();
      },
    ).pipe(Atom.keepAlive, Atom.withLabel(`harness:asked-again:${key}`));
    return atom;
  });
  return (chat) => askedAtom(threadKey(chat));
}
