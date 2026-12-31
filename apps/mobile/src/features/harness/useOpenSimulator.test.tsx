import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type DeviceActionInput,
  type DeviceDetail,
  DeviceNotFoundError,
  DeviceOperationError,
  type DeviceOpenInput,
  type DeviceSession,
  LOCAL_DEVICE_HOST_ID,
} from "@t3tools/contracts/device";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useOpenSimulator } from "./useOpenSimulator";

const environmentId = EnvironmentId.make("env-b");
const threadId = ThreadId.make("chat");
const session = (deviceId: string): DeviceSession => ({
  threadId,
  hostId: LOCAL_DEVICE_HOST_ID,
  deviceId,
  platform: "ios",
  openedAt: "2026-12-29T10:00:00Z",
});

async function setup() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const asked: unknown[] = [];
  const opens: ((result: AtomCommandResult<DeviceSession, unknown>) => void)[] = [];
  const launches: ((result: AtomCommandResult<DeviceDetail, unknown>) => void)[] = [];
  let current: ReturnType<typeof useOpenSimulator>;
  function Probe() {
    current = useOpenSimulator(
      {
        environmentId,
        threadId,
        simulator: { platform: "ios", device: "UDID-1", name: "iPhone 17", app: "com.example.app" },
      },
      {
        open: ({ input }: { readonly input: DeviceOpenInput }) => {
          asked.push(["open", input]);
          return new Promise((resolve) => opens.push(resolve));
        },
        act: ({ input }: { readonly input: DeviceActionInput }) => {
          asked.push([input.type, input]);
          return new Promise((resolve) => launches.push(resolve));
        },
        show: (deviceKey) => asked.push(["show", deviceKey]),
      },
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  return {
    asked,
    now: () => ({ busy: current.busy, error: current.error }),
    tap: (times = 1) => {
      const { press } = current;
      act(() => {
        for (let count = 0; count < times; count++) press();
      });
    },
    opened: (result: AtomCommandResult<DeviceSession, unknown>) =>
      act(async () => opens.shift()!(result)),
    launched: (result: AtomCommandResult<DeviceDetail, unknown>) =>
      act(async () => launches.shift()!(result)),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}
const gone = AsyncResult.failure<never, DeviceNotFoundError>(
  Cause.fail(new DeviceNotFoundError({ hostId: LOCAL_DEVICE_HOST_ID, deviceId: "UDID-1" })),
);

it("starts the device for the chat, then the app on it, then shows it", async () => {
  await using button = await setup();
  button.tap(2);
  // The agent named the device: never a real phone.
  expect(button.asked).toEqual([
    ["open", { threadId, deviceId: "UDID-1", platform: "ios", virtualOnly: true }],
  ]);
  expect(button.now().busy).toBe(true);
  // An emulator gets another id when it starts.
  await button.opened(AsyncResult.success(session("started-1")));
  expect(button.asked[1]).toEqual([
    "launchApp",
    {
      hostId: LOCAL_DEVICE_HOST_ID,
      deviceId: "started-1",
      type: "launchApp",
      appId: "com.example.app",
    },
  ]);
  await button.launched(AsyncResult.success({} as DeviceDetail));
  expect(button.asked[2]).toEqual(["show", JSON.stringify([LOCAL_DEVICE_HOST_ID, "started-1"])]);
  expect(button.now()).toEqual({ busy: false, error: null });
});

it("says that the device is gone, and shows nothing", async () => {
  await using button = await setup();
  button.tap();
  await button.opened(gone);
  expect(button.asked).toHaveLength(1);
  expect(button.now().busy).toBe(false);
  expect(button.now().error).toBe("The simulator iPhone 17 is no longer there.");
  button.tap();
  expect(button.asked).toHaveLength(2);
  expect(button.now().error).toBeNull();
});

it("shows the device all the same when its app does not start", async () => {
  await using button = await setup();
  button.tap();
  await button.opened(AsyncResult.success(session("UDID-1")));
  await button.launched(
    AsyncResult.failure(
      Cause.fail(
        new DeviceOperationError({
          operation: "launchApp",
          reason: "command_failed",
          cause: "exit 4",
        }),
      ),
    ),
  );
  expect(button.asked.map((ask) => (ask as [string])[0])).toEqual(["open", "launchApp", "show"]);
  expect(button.now().error).toBe("The app did not start. Open it on iPhone 17.");
});
