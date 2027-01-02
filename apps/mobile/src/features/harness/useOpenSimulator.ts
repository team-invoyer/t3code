import { simulatorFailure } from "@t3tools/client-runtime/harness/test-card";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DeviceActionInput,
  DeviceDetail,
  DeviceOpenInput,
  DeviceSession,
} from "@t3tools/contracts/device";
import type { HarnessTestSimulator } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react-native";
import { useRef, useState } from "react";

type Send<Input, Answer> = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<Answer, unknown>>;

/** Starts the simulator a test ran in, with its app, as a device of the ticket's chat. */
export function useOpenSimulator(
  {
    environmentId,
    threadId,
    simulator,
  }: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly simulator: HarnessTestSimulator;
  },
  from: {
    readonly open: Send<DeviceOpenInput, DeviceSession>;
    readonly act: Send<DeviceActionInput, DeviceDetail>;
    /** Shows the chat's device with this key. */
    readonly show: (deviceKey: string) => void;
  },
): { readonly busy: boolean; readonly error: string | null; readonly press: () => void } {
  const m = useMessages();
  const [state, setState] = useState<{ readonly busy: boolean; readonly error: string | null }>({
    busy: false,
    error: null,
  });
  // Two taps can arrive before `busy` is drawn.
  const running = useRef(false);

  const start = async (): Promise<string | null> => {
    const opened = await from.open({
      environmentId,
      input: {
        threadId,
        deviceId: simulator.device,
        platform: simulator.platform,
        // An agent wrote the id.
        virtualOnly: true,
      },
    });
    if (opened._tag === "Failure") return simulatorFailure("device", opened, simulator, m);
    const { hostId, deviceId } = opened.value;
    const launched = await from.act({
      environmentId,
      input: { hostId, deviceId, type: "launchApp", appId: simulator.app },
    });
    // The owner can still tap the app on the device.
    from.show(JSON.stringify([hostId, deviceId]));
    return launched._tag === "Failure" ? simulatorFailure("app", launched, simulator, m) : null;
  };
  const press = () => {
    if (running.current) return;
    running.current = true;
    setState({ busy: true, error: null });
    void start()
      .catch((defect: unknown) =>
        simulatorFailure("device", AsyncResult.failure(Cause.die(defect)), simulator, m),
      )
      .then((error) => {
        running.current = false;
        setState({ busy: false, error });
      });
  };
  return { ...state, press };
}
