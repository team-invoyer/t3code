import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";

const REMARKS_KEY = "resolver:not-right:v2";
const Remarks = Schema.Record(
  Schema.String,
  Schema.Struct({ text: Schema.String, asked: Schema.String }),
);
/** One each for the last tickets the owner wrote about without sending it. */
const REMARKS_KEPT = 50;

/** Stands for the question where the owner writes about a test that asks nothing. */
export const NO_QUESTION = "none";

/** What the owner began to write under "Not right" about a ticket's test. */
interface Remark {
  readonly text: string;
  /** The question it was written to; null once that was answered otherwise. */
  readonly asked: string | null;
  /** Its text field is open. */
  readonly writing: boolean;
}

function readRemarks(): typeof Remarks.Type {
  try {
    return getLocalStorageItem(REMARKS_KEY, Remarks) ?? {};
  } catch {
    return {};
  }
}

function keep(key: string, { asked, text }: Remark): void {
  const { [key]: _, ...others } = readRemarks();
  const kept = Object.entries(others).slice(1 - REMARKS_KEPT);
  try {
    setLocalStorageItem(
      REMARKS_KEY,
      Object.fromEntries(text === "" ? kept : [...kept, [key, { text, asked: asked ?? "" }]]),
      Remarks,
    );
  } catch {
    // Then it is kept only as long as the window is open.
  }
}

const atomOf = Atom.family((key: string) =>
  Atom.writable(
    (): Remark => {
      const { asked = "", text = "" } = readRemarks()[key] ?? {};
      return { text, asked: asked === "" ? null : asked, writing: text !== "" && asked !== "" };
    },
    (atom, next: Remark) => {
      keep(key, next);
      atom.setSelf(next);
    },
  ).pipe(Atom.keepAlive, Atom.withLabel(`harness-tests:remark:${key}`)),
);

/** By ticket, so it outlives its question, a new run of the test and a reload. */
export const remarkAtom = (environmentId: EnvironmentId, ticket: string) =>
  atomOf(`${environmentId} ${ticket}`);

/** What the owner wrote about the tests of a computer goes with it. */
export const clearRemarks = (
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): void => {
  const isThere = (key: string) => key.startsWith(`${environmentId} `);
  for (const key of Object.keys(readRemarks()).filter(isThere)) {
    registry.set(atomOf(key), { text: "", asked: null, writing: false });
  }
  for (const key of [...registry.get(tooLatesAtom).keys()].filter(isThere)) {
    registry.set(tooLateOf(key), null);
  }
};

export const changeRemark = (
  registry: AtomRegistry.AtomRegistry,
  atom: ReturnType<typeof remarkAtom>,
  next: Partial<Remark>,
) => registry.set(atom, { ...registry.get(atom), ...next });

/** Why the owner could not take a kept yes back. */
interface TooLate {
  readonly text: string;
  readonly run: string;
  readonly asked: RuntimeRequestId;
}

const tooLatesAtom = Atom.make<ReadonlyMap<string, TooLate>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("harness-tests:too-lates"),
);
const tooLateOf = Atom.family((key: string) =>
  Atom.writable(
    (get) => get(tooLatesAtom).get(key) ?? null,
    (context, late: TooLate | null) => {
      const lates = new Map(context.get(tooLatesAtom));
      if (late === null) lates.delete(key);
      else lates.set(key, late);
      context.set(tooLatesAtom, lates);
    },
  ).pipe(Atom.withLabel(`harness-tests:too-late:${key}`)),
);

/** By ticket as well: what won the race against the owner has mostly ended the question. */
export const tooLateAtom = (environmentId: EnvironmentId, ticket: string) =>
  tooLateOf(`${environmentId} ${ticket}`);

/** Asked again, tested again, checked live or refused there is nothing left of it to say. */
export const saysTooLate = (
  late: TooLate | null,
  test: Pick<HarnessTestRow, "run" | "question" | "notLive" | "record"> | null,
): late is TooLate =>
  late !== null &&
  test?.run === late.run &&
  (test.question === null || test.question.requestId === late.asked) &&
  test.notLive === undefined &&
  test.record?.live == null;
