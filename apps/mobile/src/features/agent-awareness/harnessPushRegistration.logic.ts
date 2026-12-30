import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessPushDevice } from "@t3tools/contracts/harnessPush";

type Listen<A> = (listener: (value: A) => unknown) => () => void;

/** The phone and its connected hosts, as the registration needs them. */
export interface HarnessPushPhone {
  readonly connected: () => Iterable<EnvironmentId>;
  /** Hears the connected hosts now and after each change. */
  readonly onConnected: Listen<Iterable<EnvironmentId>>;
  /** The app comes back to the foreground. */
  readonly onReturn: Listen<void>;
  readonly onToken: Listen<string>;
  readonly permission: () => Promise<{ readonly granted: boolean; readonly canAskAgain: boolean }>;
  /** Whether alerts are allowed, asking when the system lets it; null when that failed. */
  readonly ask: () => Promise<boolean | null>;
  readonly token: () => Promise<string | null>;
  /** Hears whether the system gave a token; without one no alert can reach this phone. */
  readonly onReachable: (reachable: boolean) => void;
  readonly device: (token: string) => Promise<HarnessPushDevice | null>;
  /** Whether the host took the device. */
  readonly register: (host: EnvironmentId, device: HarnessPushDevice) => Promise<boolean>;
  readonly unregister: (host: EnvironmentId, token: string) => Promise<unknown>;
}

/** Keeps this device registered with every connected host, one time each. */
export function makeHarnessPushRegistration(phone: HarnessPushPhone) {
  let device: HarnessPushDevice | null = null;
  /** Hosts that hold `device`'s current token, or are being given it. */
  const holders = new Set<EnvironmentId>();

  /** Asks for permission and reads the device token; null when alerts are not allowed. */
  const ensureDevice = async () => {
    if (device !== null) return device;
    if ((await phone.ask()) !== true) return null;
    let token: string | null = null;
    try {
      token = await phone.token();
    } finally {
      phone.onReachable(token !== null);
    }
    if (token !== null) device = await phone.device(token);
    return device;
  };

  const registerOn = async (host: EnvironmentId) => {
    if (holders.has(host)) return;
    holders.add(host);
    let held = false;
    try {
      const current = await ensureDevice();
      held = current !== null && (await phone.register(host, current));
    } catch (error) {
      console.warn("[harness-push] registration failed", error);
    }
    // Without permission, a token or a host that takes it: again on the next connect or return.
    if (!held) holders.delete(host);
  };

  const registerAll = (hosts: Iterable<EnvironmentId>) =>
    Promise.all(Array.from(hosts, registerOn));

  /**
   * Registers with every connected host that does not hold this device yet. Never asks for
   * permission: the prompt itself sends the app away and back.
   */
  const registerNow = async () => {
    if ((await phone.permission()).granted) await registerAll(phone.connected());
  };

  /** A rotated token replaces the old one on each host. */
  const tokenChanged = async (token: string) => {
    if (token === device?.token) return;
    const previous = device;
    const next = await phone.device(token);
    if (next === null) return;
    device = next;
    phone.onReachable(true);
    // The first token comes this way too, while the hosts are already being given it.
    if (previous !== null) {
      const hosts = [...holders];
      holders.clear();
      for (const host of hosts) void phone.unregister(host, previous.token);
    }
    await registerAll(phone.connected());
  };

  return {
    /**
     * The owner wants alerts: asks while the system still lets the app, and registers.
     * `inSettings` when only the system's Settings can change what they chose before.
     */
    allow: async (): Promise<"allowed" | "refused" | "inSettings"> => {
      const { granted, canAskAgain } = await phone.permission();
      if (granted || !canAskAgain) return "inSettings";
      const allowed = await phone.ask();
      if (allowed === null) return "inSettings";
      if (!allowed) return "refused";
      void registerAll(phone.connected());
      return "allowed";
    },

    /** Takes this device off a host, before the host is removed from the app. */
    leave: async (host: EnvironmentId) => {
      if (device !== null && holders.delete(host)) await phone.unregister(host, device.token);
    },

    install: () => {
      const stops = [
        phone.onConnected(registerAll),
        phone.onReturn(registerNow),
        phone.onToken(tokenChanged),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}
