import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { simulatorFailure } from "@t3tools/client-runtime/harness/test-card";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type {
  DeviceActionInput,
  DeviceDetail,
  DeviceOpenInput,
  DeviceSession,
} from "@t3tools/contracts/device";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessTestSimulator } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { use } from "react";

/** What the chat's Device panel does, for the chat a test is asked about in. */
export interface SimulatorPanel {
  readonly chat: ScopedThreadRef;
  /** Opens the panel's own setup and says so; nothing in it is answered for the owner. */
  readonly setUpFirst: () => boolean;
  readonly open: (input: DeviceOpenInput) => Promise<AtomCommandResult<DeviceSession, unknown>>;
  readonly act: (input: DeviceActionInput) => Promise<AtomCommandResult<DeviceDetail, unknown>>;
  /** Shows the device beside the chat. */
  readonly show: (session: DeviceSession, name: string) => void;
}

/** By chat and device: the Testing tab leads to the chat before it is known how it ended. */
const openingAtom = Atom.family((key: string) =>
  Atom.make<{ readonly busy: boolean; readonly error: string | null }>({
    busy: false,
    error: null,
  }).pipe(Atom.keepAlive, Atom.withLabel(`harness-tests:opening-simulator:${key}`)),
);

/** Starts the simulator a test ran in, with its app, as a device of the chat. */
export function useOpenSimulator(
  simulator: HarnessTestSimulator,
  panel: SimulatorPanel,
): { readonly busy: boolean; readonly error: string | null; readonly press: () => void } {
  const m = useMessages();
  const registry = use(RegistryContext);
  const { threadId } = panel.chat;
  const atom = openingAtom(`${threadKey(panel.chat)} ${simulator.device}`);

  const start = async (): Promise<string | null> => {
    const { app, device, name, platform } = simulator;
    // An agent wrote the id: it must not lead to a real phone.
    const opened = await panel.open({ threadId, deviceId: device, platform, virtualOnly: true });
    if (opened._tag === "Failure") return simulatorFailure("device", opened, simulator, m);
    const { deviceId, hostId } = opened.value;
    const launched = await panel.act({ hostId, deviceId, type: "launchApp", appId: app });
    // The owner can still start the app on the device.
    panel.show(opened.value, name);
    return launched._tag === "Failure" ? simulatorFailure("app", launched, simulator, m) : null;
  };
  const press = () => {
    if (registry.get(atom).busy || panel.setUpFirst()) return;
    registry.set(atom, { busy: true, error: null });
    void start()
      .catch((defect: unknown) =>
        simulatorFailure("device", { cause: Cause.die(defect) }, simulator, m),
      )
      .then((error) => registry.set(atom, { busy: false, error }));
  };
  return { ...useAtomValue(atom), press };
}
