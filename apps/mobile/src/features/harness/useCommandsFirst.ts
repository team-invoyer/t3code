import { letsCommandsRun, seenLines } from "@t3tools/client-runtime/harness/live-commands";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import { liveCommandsShownWhole, splitLiveCommands } from "@t3tools/shared/ownerText";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isInSight, type ScreenSight, watchSight } from "../../components/ui/screenSight";

/** A little of what stands above a line shows that nothing was left out. */
const ABOVE = 20;

/** The commands that a chat's plain questions list, and whether these answers let them run. */
export function commandsAsked(
  questions: ReadonlyArray<Pick<ThreadUserInputQuestion, "id" | "question">>,
  answers: Readonly<Record<string, string | ReadonlyArray<string>>> | null,
): { readonly commands: ReadonlyArray<string>; readonly letsRun: boolean } {
  const listed = questions.map(({ id, question }) => {
    const { commands } = splitLiveCommands(question);
    const letsRun = commands.length > 0 && [answers?.[id] ?? []].flat().some(letsCommandsRun);
    return { commands, letsRun };
  });
  return {
    commands: listed.flatMap(({ commands }) => commands),
    letsRun: listed.some(({ letsRun }) => letsRun),
  };
}

interface List {
  /** Of what scrolls: the list, or the card it stands in. */
  readonly height?: number;
  readonly offset?: number;
  /** In a card: where the list with its heading starts, and the list in that. */
  readonly blockTop?: number;
  readonly listTop?: number;
}

interface Row {
  /** Where the row starts in the list, and its text in the row. */
  readonly top?: number;
  readonly textTop?: number;
  /** Its text as it is wrapped now. */
  readonly lines?: ReadonlyArray<{ readonly y: number; readonly height: number }>;
}

/**
 * Commands for the live system: an answer that lets them run goes once every line of them has
 * really been on screen. Until then a press leads to the first one that has not. It remembers what
 * was seen, so give the component the question's id as its key.
 */
export function useCommandsFirst(
  commands: ReadonlyArray<string>,
  from: {
    readonly now: () => number;
    readonly scrollTo: (y: number) => void;
    /** It does not scroll by itself, but with the card around it. */
    readonly inCard?: boolean;
    /** Its card is folded away. */
    readonly isFolded?: boolean;
    readonly screen: ScreenSight;
  },
): {
  /** Whether they can be allowed at all. */
  readonly isWhole: boolean;
  /** Goes on by what is in sight; null at the end of the list. */
  readonly more: (() => void) | null;
  /** What is known of the list and its rows as they are drawn. */
  readonly list: (part: List) => void;
  readonly row: (place: number, part: Row) => void;
  readonly press: (answer: () => void) => void;
} {
  const isWhole = liveCommandsShownWhole(commands);
  const [seen] = useState(() => seenLines(from.now));
  const [hasMore, setHasMore] = useState(false);
  const place = useRef<List & { readonly height: number; readonly offset: number }>({
    height: 0,
    offset: 0,
    ...(from.inCard ? {} : { blockTop: 0, listTop: 0 }),
  });
  const rows = useRef(new Map<number, Row>());
  const { navigation, app } = from.screen;
  const isOnScreen = useRef<boolean>(null);
  const isFolded = from.isFolded === true;
  const folded = useRef(isFolded);

  /** Null until all of them are drawn. */
  const linesNow = () => {
    const { blockTop, listTop } = place.current;
    if (blockTop === undefined || listTop === undefined) return null;
    const lines: Array<{ readonly top: number; readonly bottom: number }> = [];
    for (const at of commands.keys()) {
      const { top, textTop, lines: own } = rows.current.get(at) ?? {};
      if (top === undefined || textTop === undefined || !own?.length) return null;
      const start = blockTop + listTop + top + textTop;
      lines.push(...own.map(({ y, height }) => ({ top: start + y, bottom: start + y + height })));
    }
    return lines;
  };
  const look = () => {
    const { height, offset } = place.current;
    const lines = linesNow();
    if (height === 0 || lines === null) return;
    if (isOnScreen.current === null) isOnScreen.current = isInSight(from.screen);
    const isShown = isOnScreen.current && !folded.current;
    seen.look(
      lines.map(({ top, bottom }) => isShown && top >= offset - 1 && bottom <= offset + height + 1),
    );
    setHasMore(lines.some(({ bottom }) => bottom > offset + height + 1));
  };
  const sightChanged = useEffectEvent((isIn: boolean) => {
    isOnScreen.current = isIn;
    look();
  });
  const foldChanged = useEffectEvent((next: boolean) => {
    folded.current = next;
    look();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what lies over the screen is known outside React
  useEffect(() => watchSight({ navigation, app }, sightChanged), [navigation, app]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the clock of what was read runs outside React
  useEffect(() => foldChanged(isFolded), [isFolded]);
  return {
    isWhole,
    more: hasMore ? () => from.scrollTo(place.current.offset + place.current.height - ABOVE) : null,
    list: (part) => {
      place.current = { ...place.current, ...part };
      look();
    },
    row: (at, part) => {
      rows.current.set(at, { ...rows.current.get(at), ...part });
      look();
    },
    press: (answer) => {
      if (commands.length === 0) return answer();
      if (!isWhole) return;
      // A finger on the button: nothing lies over it, whatever was heard.
      if (isOnScreen.current === false) {
        isOnScreen.current = true;
        look();
      }
      const line = seen.missing();
      if (line === null) return answer();
      const missing = linesNow()?.[line];
      if (missing !== undefined) from.scrollTo(Math.max(0, missing.top - ABOVE));
    },
  };
}
