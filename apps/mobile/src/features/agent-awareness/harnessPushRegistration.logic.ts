import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessPushDevice } from "@t3tools/contracts/harnessPush";

type Listen<A> = (listener: (value: A) => unknown) => () => void;

const MINUTE_MS = 60_000;
/** Between two tries to reach a host that stays off. */
const LONGEST_WAIT_MS = 60 * MINUTE_MS;
/** A host drops a phone that gave no sign for this long. */
const HOST_FORGETS_MS = 30 * 24 * 60 * MINUTE_MS;

/** A host that was given this phone's token, and where it hears without a connection. */
export interface HarnessPushHolder {
  readonly environmentId: EnvironmentId;
  /**
   * Made here for this registration alone, to end its alerts without a sign-in: one that was told
   * to somebody else ends nothing later. An older app gave none.
   */
  readonly leaveKey?: string | undefined;
  /** Those of earlier registrations that it may still have, as `older` or for want of an answer. */
  readonly olderKeys?: ReadonlyArray<string> | undefined;
  readonly token: string;
  /** Tokens it was given before and has not let go: it may still send alerts to them. */
  readonly older?: ReadonlyArray<string> | undefined;
  /** The first is the one it was connected over. */
  readonly addresses: ReadonlyArray<string>;
  /** When it was given, in ms. */
  readonly at: number;
}

/** What a host that is gone from the app is told, and where: never a token. */
export interface HarnessPushLeaving {
  readonly environmentId: EnvironmentId;
  readonly leaveKeys: ReadonlyArray<string>;
  readonly addresses: ReadonlyArray<string>;
}

const keysOf = ({ leaveKey, olderKeys = [] }: HarnessPushHolder): ReadonlyArray<string> =>
  leaveKey === undefined ? olderKeys : [leaveKey, ...olderKeys];

/**
 * The computers that alert this phone: those the owner said are theirs. One that they switched off,
 * or that is at another address now, is told to end that.
 */
export const computersThatAlert = (
  entries: ReadonlyMap<
    EnvironmentId,
    { readonly enabled: boolean; readonly confirmed?: true | undefined }
  >,
): ReadonlySet<EnvironmentId> =>
  new Set(
    [...entries].flatMap(([environmentId, { enabled, confirmed }]) =>
      enabled && confirmed === true ? [environmentId] : [],
    ),
  );

/** Only these get the phone's token. Until the list is read it is nobody. */
export const connectedThatAlert = (
  connected: Iterable<EnvironmentId>,
  alerting: ReadonlySet<EnvironmentId> | null,
): ReadonlySet<EnvironmentId> =>
  new Set([...connected].filter((environmentId) => alerting?.has(environmentId) === true));

/** The phone and its connected hosts, as the registration needs them. */
export interface HarnessPushPhone {
  readonly connected: () => Iterable<EnvironmentId>;
  /** Hears the connected hosts now and after each change. */
  readonly onConnected: Listen<Iterable<EnvironmentId>>;
  /** The hosts that may alert this phone, also those that are off; null until the list is read. */
  readonly saved: () => ReadonlySet<EnvironmentId> | null;
  /** Hears `saved` now and after each change. */
  readonly onSaved: Listen<unknown>;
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
  /** A new random key. */
  readonly key: () => string;
  /** `unknown`: the answer was lost, so the host may have taken the device. */
  readonly register: (
    host: EnvironmentId,
    device: HarnessPushDevice,
    leaveKey: string,
  ) => Promise<"taken" | "refused" | "unknown">;
  /** Whether the host let the token go. */
  readonly unregister: (host: EnvironmentId, token: string) => Promise<boolean>;
  readonly addresses: (host: EnvironmentId) => Promise<ReadonlyArray<string>>;
  /** Ends the alerts of a host that is gone; whether it surely was that host that answered. */
  readonly leave: (host: HarnessPushLeaving) => Promise<boolean>;
  /** Kept across starts of the app. */
  readonly holders: {
    readonly load: () => Promise<ReadonlyArray<HarnessPushHolder>>;
    readonly save: (holders: ReadonlyArray<HarnessPushHolder>) => Promise<void>;
  };
  readonly now: () => number;
  /** Runs it after so many ms, unless the answer is called before. */
  readonly later: (run: () => unknown, ms: number) => () => void;
}

/**
 * Keeps this device registered with every connected host, and ends that with each host that goes
 * from the app, however it goes: `holders` is written before a host gets the token, and a holder
 * is forgotten only once the host has answered.
 */
export function makeHarnessPushRegistration(phone: HarnessPushPhone) {
  let device: HarnessPushDevice | null = null;
  /** Hosts that got `device` over the connection they have now, or are being given it. */
  const told = new Set<EnvironmentId>();
  /** When a registration was cut off: it may still arrive after the host's answer to `leave`. */
  const cutAt = new Map<EnvironmentId, number>();
  let holders: Promise<Map<EnvironmentId, HarnessPushHolder>> | null = null;
  let saving: Promise<void> = Promise.resolve();
  let stopWaiting = () => {};

  const readHolders = () => {
    holders ??= phone.holders.load().then(
      (all) => new Map(all.map((holder) => [holder.environmentId, holder])),
      (error: unknown) => {
        holders = null;
        throw error;
      },
    );
    return holders;
  };
  const writeHolder = async (host: EnvironmentId, holder: HarnessPushHolder | null) => {
    const all = await readHolders();
    const before = all.get(host);
    const put = (next: HarnessPushHolder | null | undefined) =>
      next ? all.set(host, next) : all.delete(host);
    put(holder);
    // One write after the other: an earlier one that lands last would drop a host.
    const saved = saving.then(() => phone.holders.save([...all.values()]));
    saving = saved.catch(() => {});
    try {
      await saved;
    } catch (error) {
      put(before);
      throw error;
    }
  };

  const warn = (error: unknown) => console.warn("[harness-push] registration failed", error);
  const queue = new Map<EnvironmentId, Promise<void>>();
  /** One thing at a time with each host. */
  const inTurn = (host: EnvironmentId, run: () => Promise<void>) => {
    const next = (queue.get(host) ?? Promise.resolve()).then(run).catch(warn);
    queue.set(host, next);
    return next;
  };

  /** Asks for permission and reads the device token; null when alerts are not allowed. */
  const ensureDevice = async () => {
    if (device !== null) return (await phone.permission()).granted ? device : null;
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

  const mayStillArrive = (host: EnvironmentId) =>
    phone.now() - (cutAt.get(host) ?? -Infinity) < MINUTE_MS;
  const isConnected = (host: EnvironmentId) => Array.from(phone.connected()).includes(host);

  const register = async (host: EnvironmentId, current: HarnessPushDevice) => {
    if (!isConnected(host)) return false;
    const before = (await readHolders()).get(host);
    const given = before === undefined ? [] : [before.token, ...(before.older ?? [])];
    const older = given.filter((token) => token !== current.token);
    const olderKeys = before === undefined ? [] : keysOf(before);
    const leaveKey = phone.key();
    const holder = {
      environmentId: host,
      leaveKey,
      token: current.token,
      addresses: await phone.addresses(host),
      at: phone.now(),
    };
    await writeHolder(host, {
      ...holder,
      ...(older.length === 0 ? {} : { older }),
      ...(olderKeys.length === 0 ? {} : { olderKeys }),
    });
    const answer = await phone.register(host, current, leaveKey);
    if (answer === "refused") {
      // It has what it had before, and nothing if that was nothing.
      await writeHolder(host, before ?? null);
      return false;
    }
    if (answer === "unknown") {
      cutAt.set(host, phone.now());
      return false;
    }
    const gone = await Promise.all(older.map((token) => phone.unregister(host, token)));
    // It keeps one registration for a token: this one, or one that was cut off and arrives after it.
    if (gone.every(Boolean) && olderKeys.length + older.length > 0) {
      await writeHolder(host, mayStillArrive(host) ? { ...holder, olderKeys } : holder);
    }
    return true;
  };

  const registerOn = async (host: EnvironmentId) => {
    if (told.has(host)) return;
    told.add(host);
    let held = false;
    try {
      // Not in the host's turn: the system may never answer, and a host that goes must not wait.
      const current = await ensureDevice();
      if (current !== null) {
        await inTurn(host, async () => {
          held = await register(host, current);
        });
      }
    } catch (error) {
      warn(error);
    }
    // Without permission, a token or a host that takes it: again on the next connect or return.
    if (!held) told.delete(host);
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

  /** A new connection registers again: a host counts on a sign of this phone now and then. */
  const connectionsChanged = (connected: Iterable<EnvironmentId>) => {
    const now = new Set(connected);
    for (const host of told) if (!now.has(host)) told.delete(host);
    return registerAll(now);
  };

  /** A rotated token replaces the old one on each host. */
  const tokenChanged = async (token: string) => {
    if (token === device?.token) return;
    if (!(await phone.permission()).granted) {
      device = null;
      told.clear();
      return;
    }
    const previous = device;
    const next = await phone.device(token);
    if (next === null) return;
    device = next;
    // The first token comes this way too, while the hosts are already being given it.
    if (previous !== null) told.clear();
    phone.onReachable(true);
    await registerAll(phone.connected());
  };

  const isGone = (host: EnvironmentId) => phone.saved()?.has(host) === false;

  /** Once the host said that it let the phone go. */
  const forget = async (host: EnvironmentId) => {
    if (mayStillArrive(host)) return;
    cutAt.delete(host);
    await writeHolder(host, null);
  };

  const leave = async (host: EnvironmentId) => {
    const holder = (await readHolders()).get(host);
    if (holder === undefined || !isGone(host)) return;
    const { addresses, at } = holder;
    const leaveKeys = keysOf(holder);
    if (leaveKeys.length === 0 || phone.now() - at >= HOST_FORGETS_MS) {
      return writeHolder(host, null);
    }
    if (await phone.leave({ environmentId: host, leaveKeys, addresses }).catch(() => false)) {
      await forget(host);
    }
  };

  /** Ends the alerts of a host over the connection it still has, before it goes. */
  const part = (host: EnvironmentId) =>
    inTurn(host, async () => {
      const holder = (await readHolders()).get(host);
      if (holder === undefined || !isConnected(host)) return;
      const tokens = [holder.token, ...(holder.older ?? [])];
      const gone = await Promise.all(tokens.map((token) => phone.unregister(host, token)));
      if (gone.every(Boolean)) await forget(host);
    });

  /** Ends the alerts of every host that is gone, and goes on until all have answered. */
  const leaveAll = async (wait = MINUTE_MS): Promise<void> => {
    const goneOnes = async () => [...(await readHolders()).keys()].filter(isGone);
    let left = true;
    try {
      await Promise.all((await goneOnes()).map((host) => inTurn(host, () => leave(host))));
      left = (await goneOnes()).length > 0;
    } catch (error) {
      console.warn("[harness-push] could not read who holds the token", error);
    }
    stopWaiting();
    if (left) stopWaiting = phone.later(() => leaveAll(Math.min(2 * wait, LONGEST_WAIT_MS)), wait);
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

    part,

    install: () => {
      const stops = [
        phone.onConnected(connectionsChanged),
        phone.onReturn(() => Promise.all([registerNow(), leaveAll()])),
        phone.onToken(tokenChanged),
        phone.onSaved(() => leaveAll()),
      ];
      return () => {
        for (const stop of stops) stop();
        stopWaiting();
      };
    },
  };
}
