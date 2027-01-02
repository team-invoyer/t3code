import {
  answerPutsLive,
  HARNESS_TEST_ANSWERS as A,
  type HarnessTestQuestion,
  type HarnessTestQuestionKind,
  type HarnessTestRecord,
  waitsForComputer,
} from "@t3tools/contracts/harnessTests";
import type { HarnessNamedComputer } from "@t3tools/contracts/settings";

// Who puts a tested change live: the ticket's own computer, or the one the owner named for live
// work. An agent can't know whether that one is on, so the server decides what is offered.

export interface LiveComputer extends HarnessNamedComputer {
  /** Undefined while this server has just started: the computer had no time for a sign yet. */
  readonly on: boolean | undefined;
}

type Shown = Pick<HarnessTestRecord, "risky" | "liveJob" | "pullRequest">;

export interface Asked {
  readonly kind: HarnessTestQuestionKind;
  readonly options: ReadonlyArray<string>;
  /** What the question itself shows, see `splitLiveCommands`. */
  readonly commands: ReadonlyArray<string>;
  /** The owner's answer to the first question about this content. */
  readonly accepted: string | null;
}

export const whenOn = ({ name }: HarnessNamedComputer) => `Works, live when ${name} is on`;

/** Whether commands on the live system belong to it, by the question or by the record. */
export const hasCommands = (
  { commands }: Pick<Asked, "commands">,
  { liveJob }: Pick<Shown, "liveJob">,
) => commands.length > 0 || (liveJob?.steps.length ?? 0) > 0;
/** Nobody but the computer for live work can run them. */
const onlyThere = (asked: Asked, shown: Shown) =>
  hasCommands(asked, shown) && shown.liveJob?.needs.includes("serverAccess") === true;
const waitsForIt = ({ accepted }: Asked) =>
  accepted !== null && waitsForComputer(accepted) !== null;

/** Whether the second OK has to wait until the computer for live work is on. */
export const mustBeOn = (asked: Asked, shown: Shown, computer: LiveComputer | null): boolean =>
  asked.kind === "go-live" &&
  computer?.on === false &&
  onlyThere(asked, shown) &&
  !waitsForIt(asked);

/** The answers offered now. One an agent made up for a computer would be carried out by nobody. */
export function offered(
  asked: Asked,
  shown: Shown,
  computer: LiveComputer | null,
): ReadonlyArray<string> {
  const options = asked.options.filter(
    (label) => label !== A.urgent && waitsForComputer(label) === null,
  );
  if (computer === null || computer.on !== false) return options;
  if (asked.kind === "go-live") {
    return mustBeOn(asked, shown, computer)
      ? options.filter((label) => label !== A.goLive)
      : options;
  }
  // A push of the chat's own can't wait here: only a merge is the server's to do.
  if (shown.risky || shown.pullRequest === null) return options;
  // With commands the owner's script offers "Works": the second question puts it live.
  const goesOn = hasCommands(asked, shown) && !options.includes(A.putLive) ? A.works : A.putLive;
  return options.flatMap((label) =>
    label !== goesOn ? [label] : [whenOn(computer), ...(onlyThere(asked, shown) ? [] : [A.urgent])],
  );
}

/** What an answer sets going. */
export interface LiveWay {
  /** The tested commit is merged at once. */
  readonly now: boolean;
  /**
   * What the computer for live work does: `all` of the live step, merging it first when `merge`,
   * or what is `owed`, the part the ticket's own computer could not check.
   */
  readonly there: { readonly part: "all" | "owed"; readonly merge: boolean } | null;
}

export function liveWay(
  asked: Asked,
  label: string,
  shown: Shown,
  computer: LiveComputer | null,
): LiveWay {
  const now = answerPutsLive(asked.kind, label, shown.risky || hasCommands(asked, shown));
  if (computer === null) return { now, there: null };
  if (asked.kind === "test-ok") {
    // With commands the second question comes first: it hands the step out.
    const all = (merge: boolean) =>
      hasCommands(asked, shown) ? null : ({ part: "all", merge } as const);
    if (label === whenOn(computer)) return { now: false, there: all(true) };
    if (!now) return { now, there: null };
    if (label === A.putLive && shown.pullRequest !== null) return { now, there: all(false) };
    return { now, there: { part: "owed", merge: false } };
  }
  if (!now) return { now, there: null };
  if (shown.pullRequest === null) return { now, there: { part: "owed", merge: false } };
  if (computer.on !== true && waitsForIt(asked)) {
    return { now: false, there: { part: "all", merge: true } };
  }
  return { now, there: { part: computer.on === false ? "owed" : "all", merge: false } };
}

/**
 * Whether this answer puts it live now, and in another way or not at all with that computer off,
 * while nobody knows whether it is. What waits for the computer anyway hangs on nothing.
 */
export function hangsOnIt(
  asked: Asked,
  label: string,
  shown: Shown,
  computer: LiveComputer | null,
): boolean {
  if (computer === null || computer.on !== undefined) return false;
  const [on, off] = [true, false].map((is) => ({ ...computer, on: is })) as [
    LiveComputer,
    LiveComputer,
  ];
  const without = liveWay(asked, label, shown, off);
  return (
    without.now &&
    (!offered(asked, shown, off).includes(label) ||
      without.there?.part !== liveWay(asked, label, shown, on).there?.part)
  );
}

/** Whether something of this answer goes live now or later, so that a hold keeps it back. */
export const leadsLive = (...about: Parameters<typeof liveWay>): boolean => {
  const [asked, label, shown] = about;
  const { now, there } = liveWay(...about);
  return (
    now ||
    there !== null ||
    label === A.putLive ||
    (label === A.works && !shown.risky && hasCommands(asked, shown)) ||
    waitsForComputer(label) !== null
  );
};

/** The computer that runs the commands once the owner says "Put it live". */
export const runsOn = (asked: Asked, shown: Shown, computer: LiveComputer | null, own: string) =>
  computer !== null &&
  (mustBeOn(asked, shown, computer) ||
    liveWay(asked, A.goLive, shown, computer).there?.part === "all")
    ? computer.name
    : own;

/** What the owner is told while that computer is off. */
export function awayFor(
  asked: Asked,
  shown: Shown,
  computer: LiveComputer | null,
): HarnessTestQuestion["away"] {
  if (computer === null || computer.on !== false) return undefined;
  const away = { computer: computer.name, onlyThere: onlyThere(asked, shown) };
  const waits = liveWay(asked, A.goLive, shown, computer).there?.merge === true;
  return waits ? { ...away, waits } : away;
}

/** The part of a live step that the computer for live work does. */
export interface LivePart {
  readonly computer: string;
  readonly part: "all" | "owed";
}

/** What the ticket's chat leaves to that computer once its change is merged. */
export const leftTo = ({ computer, part }: LivePart) =>
  part === "owed"
    ? `What you can't reach from here, record as owed: ${computer} does that part once it is on.`
    : `${computer} does the live step: it runs the commands the owner allowed, if there are any, and checks the live version. Do neither here. Record the live check as owed, "the live step on ${computer}", and end your turn. How it went comes into this chat.`;
