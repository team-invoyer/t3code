import { seenLines } from "@t3tools/client-runtime/harness/live-commands";
import type { TestCard } from "@t3tools/client-runtime/harness/test-card";
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { liveCommandsShownWhole } from "@t3tools/shared/ownerText";
import { useGT } from "gt-react";
import { useState } from "react";

import { ApprovalParts, wholeText } from "~/components/chat/ApprovalText";
import { cn } from "~/lib/utils";

import { MoreBelow } from "../MoreBelow";
import { useMoreBelow } from "../useMoreBelow";

/** What covers or moves the list tells nobody, so it is looked at so often while it stands there. */
const LOOK_EVERY_MS = 100;

const LINE_ABOVE_PX = 20;

interface CommandList {
  readonly isSeen: () => boolean;
  /** Leads to the first line that has not been on screen. */
  readonly goOn: () => void;
}
interface Question {
  /** The computer that asks: two can give a question the same id. */
  readonly environmentId: EnvironmentId;
  readonly requestId: RuntimeRequestId;
}
const keyOf = ({ environmentId, requestId }: Question) => `${environmentId} ${requestId}`;
/** By question: every list of its commands that stands somewhere now. */
const lists = new Map<string, Set<CommandList>>();

/**
 * For every answer that lets the commands of a question run: it goes once all of them have been on
 * screen. Until then a press leads to the next of them.
 */
export function afterCommands(question: Question, answer: () => void): void {
  const shown = [...(lists.get(keyOf(question)) ?? [])];
  if (shown.some((list) => list.isSeen())) return answer();
  for (const list of shown) list.goOn();
}

/** The lines as they are wrapped now. */
function linesOf(list: HTMLElement): ReadonlyArray<DOMRect> {
  const range = list.ownerDocument.createRange();
  return [...list.children].flatMap((command) => {
    range.selectNodeContents(command);
    return [...range.getClientRects()];
  });
}

/** Nothing cuts it off and nothing lies on it. */
function isInSight(list: HTMLElement, { bottom, left, right, top }: DOMRect): boolean {
  const box = list.getBoundingClientRect();
  const isTop = (x: number, y: number) => list.contains(list.ownerDocument.elementFromPoint(x, y));
  return (
    isTop(Math.max(left, box.left) + 1, top + 2) &&
    isTop(Math.min(right, box.right) - 1, bottom - 2)
  );
}

const BOX =
  "max-h-[min(14rem,30dvh)] overflow-y-auto rounded-lg border border-input bg-card font-mono text-xs leading-4.5 wrap-anywhere whitespace-break-spaces text-label-primary outline-none select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

const rowsOf = (commands: ReadonlyArray<string>) =>
  commands.map((command, place) => (
    // oxlint-disable-next-line react/no-array-index-key -- two commands may read alike
    <li key={place} className="border-t border-border px-2.5 py-1.5 first:border-t-0">
      <ApprovalParts parts={wholeText(command)} />
    </li>
  ));

/** The command a live step stopped at, whole, and what had run on the live server before it. */
export function StoppedCommands({
  command,
  ran,
}: Pick<NonNullable<NonNullable<TestCard["liveStep"]>["stoppedAt"]>, "ran"> & {
  /** Null where the question about it shows it. */
  readonly command: string | null;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-harness-stopped-at="">
      {command === null ? null : (
        <ul tabIndex={0} aria-label={gt`Not allowed`} className={cn(BOX, "border-destructive")}>
          {rowsOf([command])}
        </ul>
      )}
      {ran.length === 0 ? null : (
        <>
          <p className="text-xs text-label-secondary">{gt`Ran before it`}</p>
          <ul tabIndex={0} aria-label={gt`Ran before it`} className={BOX}>
            {rowsOf(ran)}
          </ul>
        </>
      )}
    </div>
  );
}

interface LiveCommandsProps extends Question {
  readonly commands: ReadonlyArray<string>;
  /** Of the list. */
  readonly className?: string;
}

/** What an answer lets run on the live system, each command whole and as it runs. */
export const LiveCommands = (props: LiveCommandsProps) => (
  // Others have not been seen, however many lines they have.
  <CommandsToSee key={[keyOf(props), ...props.commands].join("\n")} {...props} />
);

function CommandsToSee({ commands, className, ...question }: LiveCommandsProps) {
  const key = keyOf(question);
  const gt = useGT();
  const [seen] = useState(() => seenLines(() => performance.now()));
  const { more, watch: watchEnd, goOn } = useMoreBelow();
  const isWhole = liveCommandsShownWhole(commands);
  const watch = (list: HTMLElement | null) => {
    if (list === null) return;
    let timer: number | null = null;
    const rest = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const look = () => {
      seen.look(linesOf(list).map((line) => isInSight(list, line)));
      if (seen.missing() === null) rest();
      // A press looks as well, and may find them wrapped anew.
      else timer ??= window.setInterval(look, LOOK_EVERY_MS);
    };
    const entry: CommandList = {
      isSeen: () => {
        look();
        return isWhole && seen.missing() === null;
      },
      goOn: () => {
        const line = linesOf(list)[seen.missing() ?? 0];
        if (line === undefined) return;
        list.scrollIntoView({ block: "nearest" });
        // A little of what stands above it shows that nothing was left out.
        list.scrollTop += line.top - list.getBoundingClientRect().top - LINE_ABOVE_PX;
      },
    };
    const all = lists.get(key) ?? new Set();
    lists.set(key, all.add(entry));
    look();
    const stopWatchingEnd = watchEnd(list);
    return () => {
      rest();
      stopWatchingEnd?.();
      all.delete(entry);
      if (all.size === 0) lists.delete(key);
    };
  };
  return (
    <div className="flex flex-col gap-1.5" data-live-commands="">
      <p className="text-xs font-medium text-label-primary">
        {gt`These commands run on the live server:`}
      </p>
      <ul
        ref={watch}
        tabIndex={0}
        aria-label={gt`Commands for the live server`}
        className={cn(BOX, className)}
      >
        {rowsOf(commands)}
      </ul>
      {more ? (
        <div className="flex justify-end">
          <MoreBelow onClick={goOn} />
        </div>
      ) : null}
      {isWhole ? null : (
        <p className="text-xs text-destructive" role="alert">
          {gt`They can't be shown whole, so they can't be allowed.`}
        </p>
      )}
    </div>
  );
}
