import { useAtomValue } from "@effect/atom-react";
import { createLiveComputerAtoms } from "@t3tools/client-runtime/harness/live-computer";
import { createLiveCourierAtom } from "@t3tools/client-runtime/harness/live-courier";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessLiveComputer } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { isElectron } from "~/env";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { serverEnvironment } from "~/state/server";

import { computersAtom } from "../computers";

const OWED_KEY = "resolver:live-computer-owed:v1";
const Owed = Schema.Array(EnvironmentId);

function readOwed(): typeof Owed.Type {
  try {
    return getLocalStorageItem(OWED_KEY, Owed) ?? [];
  } catch {
    return [];
  }
}

function keepOwed(owed: typeof Owed.Type): void {
  try {
    setLocalStorageItem(OWED_KEY, owed, Owed);
  } catch {
    // Then it is known only as long as the app runs.
  }
}

export const owedAtom = Atom.make(readOwed()).pipe(
  Atom.keepAlive,
  Atom.withLabel("harness:live-computer:owed"),
);

const choiceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) => get(serverEnvironment.settingsValueAtom(environmentId))?.harnessLiveComputer,
  ).pipe(Atom.withLabel(`harness:live-computer:${environmentId}`)),
);

const live = createLiveComputerAtoms({
  // Without a server of its own, as on a website, the first computer's choice counts.
  homeAtom: Atom.make(
    (get) => get(localEnvironmentIdAtom) ?? get(computersAtom)[0]?.environmentId ?? null,
  ),
  computersAtom,
  choiceAtom,
  owedAtom,
  pairedAtom: Atom.make((get): ReadonlySet<EnvironmentId> | null => {
    const catalog = AsyncResult.getOrElse(get(environmentCatalog.catalogAtom), () => null);
    return catalog?.isReady === true ? new Set(catalog.entries.keys()) : null;
  }).pipe(Atom.withLabel("harness:paired-computers")),
  save: async (registry, environmentId, value) => {
    const result = await runAtomCommand(
      registry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { harnessLiveComputer: value } } },
      { reportFailure: false },
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const label =
        registry.get(computersAtom).find((computer) => computer.environmentId === environmentId)
          ?.name ?? environmentId;
      const m = await getMessages();
      toastManager.add({
        type: "error",
        title: m(msg("Setting not saved")),
        description: m(
          msg`Could not save on ${{ label }}: ${{ error: error instanceof Error ? error.message : String(error) }}`,
        ),
      });
    }
    return result._tag === "Success";
  },
});

export const { choose: chooseLiveComputer, share: shareLiveComputer } = live;
export const useLiveComputer = () => useAtomValue(live.standAtom);

/** What this app's own server has while it is the computer for live work, else null. */
const liveHereAtom = Atom.make((get): HarnessLiveComputer | null => {
  const own = get(localEnvironmentIdAtom);
  const choice = own === null ? null : get(choiceAtom(own));
  return choice?.environmentId === own ? (choice ?? null) : null;
}).pipe(Atom.withLabel("harness:live-here"));

const courierAtom = createLiveCourierAtom(connectionAtomRuntime, {
  liveAtom: liveHereAtom,
  computersAtom,
});

/**
 * For as long as the app runs. Only the desktop app sits beside its own server and can carry live
 * steps to it; one page draws all its windows, so it carries once. A browser's page never does.
 */
export function startLiveWork(
  registry: AtomRegistry.AtomRegistry,
  desktop = isElectron ? window.desktopBridge : undefined,
): () => void {
  const stops = [registry.subscribe(owedAtom, keepOwed), live.start(registry)];
  if (desktop !== undefined) {
    stops.push(
      registry.mount(courierAtom),
      live.forgetRemoved(registry),
      registry.subscribe(liveHereAtom, (here) => void desktop.setRunsWhenClosed?.(here !== null), {
        immediate: true,
      }),
    );
  }
  return () => {
    for (const stop of stops) stop();
  };
}
