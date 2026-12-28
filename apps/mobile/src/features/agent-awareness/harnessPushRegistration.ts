import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_PUSH_WS_METHODS, type HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Application from "expo-application";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { requestAgentNotificationPermission } from "./notificationPermissions";

// Harness hosts send phone alerts themselves (APNs/FCM). Each connected host gets this device's
// token; a tap opens the thread through installAgentNotificationNavigation.

const register = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: `environment-data:${HARNESS_PUSH_WS_METHODS.register}`,
  tag: HARNESS_PUSH_WS_METHODS.register,
});
const unregister = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: `environment-data:${HARNESS_PUSH_WS_METHODS.unregister}`,
  tag: HARNESS_PUSH_WS_METHODS.unregister,
});

let device: HarnessPushDevice | null = null;
/** Hosts that hold `device`'s current token. */
const registeredOn = new Set<EnvironmentId>();

const deviceFor = async (token: string): Promise<HarnessPushDevice | null> => {
  if (Platform.OS === "android") return { platform: "android", token };
  if (Platform.OS !== "ios") return null;
  const environment = await Application.getIosPushNotificationServiceEnvironmentAsync();
  return {
    platform: "ios",
    token,
    apnsEnvironment: environment ?? (__DEV__ ? "development" : "production"),
  };
};

/** Asks for permission once and reads the device token; null when alerts are not allowed. */
const ensureDevice = async (): Promise<HarnessPushDevice | null> => {
  if (device !== null) return device;
  const permission = await Effect.runPromise(
    requestAgentNotificationPermission.pipe(
      Effect.orElseSucceed(() => ({ type: "unsupported" }) as const),
    ),
  );
  if (permission.type !== "granted") return null;
  const token = await Notifications.getDevicePushTokenAsync();
  if (typeof token.data !== "string") return null;
  device = await deviceFor(token.data);
  return device;
};

const registerOn = async (environmentId: EnvironmentId) => {
  if (registeredOn.has(environmentId)) return;
  registeredOn.add(environmentId);
  const current = await ensureDevice();
  if (current === null) {
    registeredOn.delete(environmentId);
    return;
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    register,
    { environmentId, input: current },
    { reportFailure: false },
  );
  // A host without the method or this device's permission: try again on the next connect.
  if (result._tag === "Failure") registeredOn.delete(environmentId);
};

/** Takes this device off a host, before the host is removed from the app. */
export async function unregisterHarnessPush(environmentId: EnvironmentId): Promise<void> {
  if (device === null || !registeredOn.has(environmentId)) return;
  registeredOn.delete(environmentId);
  await runAtomCommand(
    appAtomRegistry,
    unregister,
    { environmentId, input: { token: device.token } },
    { reportFailure: false },
  );
}

/**
 * Registers this device with every connected host, and again with each one that connects
 * later. A rotated token replaces the old one on each host.
 */
export function installHarnessPushRegistration(): () => void {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return () => {};
  const registerAll = (environmentIds: Iterable<EnvironmentId>) => {
    for (const environmentId of environmentIds) {
      void registerOn(environmentId).catch((error: unknown) => {
        console.warn("[harness-push] registration failed", error);
      });
    }
  };
  const unsubscribe = appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, registerAll, {
    immediate: true,
  });
  const tokenSubscription = Notifications.addPushTokenListener((token) => {
    if (typeof token.data !== "string" || token.data === device?.token) return;
    const previous = device;
    const hosts = [...registeredOn];
    void deviceFor(token.data).then(async (next) => {
      if (next === null) return;
      device = next;
      registeredOn.clear();
      for (const environmentId of hosts) {
        if (previous !== null) {
          await runAtomCommand(
            appAtomRegistry,
            unregister,
            { environmentId, input: { token: previous.token } },
            { reportFailure: false },
          );
        }
      }
      registerAll(appAtomRegistry.get(connectedEnvironmentIdsAtom));
    });
  });
  return () => {
    unsubscribe();
    tokenSubscription.remove();
  };
}
