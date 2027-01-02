import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import { describe, expect, it } from "vite-plus/test";

import {
  computersThatAlert,
  connectedThatAlert,
  type HarnessPushHolder,
  makeHarnessPushRegistration,
} from "./harnessPushRegistration.logic";

const [macA, macB, macC] = ["mac-a", "mac-b", "mac-c"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];
const device = (token: string): HarnessPushDevice => ({
  platform: "ios",
  token,
  apnsEnvironment: "development",
});

const listeners = <A>() => {
  const all = new Set<(value: A) => unknown>();
  return {
    add: (listener: (value: A) => unknown) => {
      all.add(listener);
      return () => void all.delete(listener);
    },
    /** Ends once every listener has done what it does. */
    tell: async (value: A) => {
      await Promise.all(Array.from(all, (listener) => listener(value)));
    },
  };
};

/** What the phone keeps across starts of the app. */
const makeStorage = () => ({
  holders: [] as ReadonlyArray<HarnessPushHolder>,
  broken: false,
  /** What the next write waits for: the system may finish a later one before it. */
  slow: null as Promise<void> | null,
});

/** A phone whose owner, system and hosts answer as the test says. */
const makePhone = (hosts: ReadonlyArray<EnvironmentId>, storage = makeStorage()) => {
  const connections = listeners<Iterable<EnvironmentId>>();
  const returns = listeners<void>();
  const tokens = listeners<string>();
  const saves = listeners<unknown>();
  let again: (() => unknown) | null = null;
  const phone = {
    permission: { granted: true, canAskAgain: true },
    /** What the owner answers when asked; null when the prompt fails. */
    answer: true as boolean | null | Promise<boolean>,
    asked: 0,
    connected: hosts,
    /** The computers in the app, those that are off too; null until the list is read. */
    saved: new Set(hosts) as ReadonlySet<EnvironmentId> | null,
    /** Computers that answer without a connection. */
    answering: new Set(hosts),
    now: 0,
    /** After how many minutes it wanted to go on. */
    waits: [] as Array<number>,
    /** The system has no device token to give, as without a network. */
    tokenless: false,
    /** The system does not answer at all, as when it can't reach Apple. */
    hangs: false,
    /** The token the system gives now. */
    current: "token-1",
    /** The first token also comes as an event, before the app has its answer. */
    announces: false,
    /** Computers whose answer gets lost. */
    failing: new Set<EnvironmentId>(),
    /** Computers that only let this phone read. */
    refusing: new Set<EnvironmentId>(),
    keys: 0,
    /** Which key each registration carried. */
    given: [] as Array<string>,
    /** What the registration last said about alerts reaching this phone. */
    reachable: null as boolean | null,
    calls: [] as Array<string>,
    onRegister: (): void | Promise<void> => {},
  };
  const starting: Array<unknown> = [];
  const registration = makeHarnessPushRegistration({
    connected: () => phone.connected,
    onConnected: (listener) => {
      starting.push(listener(phone.connected));
      return connections.add(listener);
    },
    onReturn: returns.add,
    onToken: tokens.add,
    saved: () => phone.saved,
    onSaved: (listener) => {
      starting.push(listener(undefined));
      return saves.add(listener);
    },
    addresses: (host) => Promise.resolve([`http://${host}`]),
    holders: {
      load: () => Promise.resolve(storage.holders),
      save: async (holders) => {
        if (storage.broken) throw new Error("storage is locked");
        const { slow } = storage;
        storage.slow = null;
        if (slow !== null) await slow;
        storage.holders = holders;
      },
    },
    now: () => phone.now,
    later: (run, ms) => {
      phone.waits.push(ms / 60_000);
      again = run;
      return () => {
        again = null;
      };
    },
    key: () => `key-${++phone.keys}`,
    leave: ({ environmentId, leaveKeys, addresses }) => {
      phone.calls.push(`leave ${environmentId} ${leaveKeys.join("+")} ${addresses.join()}`);
      return Promise.resolve(phone.answering.has(environmentId));
    },
    permission: () => Promise.resolve({ ...phone.permission }),
    ask: async () => {
      if (phone.permission.granted) return true;
      if (!phone.permission.canAskAgain) return false;
      phone.asked++;
      const answer = await phone.answer;
      if (answer !== null) phone.permission = { granted: answer, canAskAgain: false };
      return answer;
    },
    token: async () => {
      if (phone.hangs) await new Promise(() => {});
      if (phone.tokenless) throw new Error("no token");
      if (phone.announces) await tokens.tell(phone.current);
      return phone.current;
    },
    onReachable: (reachable) => {
      phone.reachable = reachable;
    },
    device: (token) => Promise.resolve(device(token)),
    register: async (host, { token }, leaveKey) => {
      phone.calls.push(`register ${host} ${token}`);
      phone.given.push(`${host} ${leaveKey}`);
      await phone.onRegister();
      return phone.refusing.has(host) ? "refused" : phone.failing.has(host) ? "unknown" : "taken";
    },
    unregister: (host, token) => {
      phone.calls.push(`unregister ${host} ${token}`);
      return Promise.resolve(!phone.failing.has(host));
    },
  });
  return Object.assign(phone, {
    registration,
    /** What the hosts were asked since the last look. */
    heard: () => phone.calls.splice(0),
    comesBack: () => returns.tell(),
    newToken: tokens.tell,
    connect: (...now: ReadonlyArray<EnvironmentId>) => {
      phone.connected = now;
      return connections.tell(now);
    },
    /** The owner takes computers out of the app, or signs out of the account they came with. */
    remove: async (...gone: ReadonlyArray<EnvironmentId>) => {
      const without = (all: Iterable<EnvironmentId>) =>
        Array.from(all).filter((host) => !gone.includes(host));
      phone.saved = new Set(without(phone.saved ?? []));
      phone.connected = without(phone.connected);
      await Promise.all([connections.tell(phone.connected), saves.tell(undefined)]);
    },
    /** A minute goes by; whether the phone had something left to do. */
    aMinuteLater: async () => {
      const run = again;
      again = null;
      phone.now += 60_000;
      await run?.();
      return run !== null;
    },
    /** The app starts; the answer stops it. */
    start: async () => {
      const stop = registration.install();
      await Promise.all(starting);
      return stop;
    },
  });
};

describe("harness push registration", () => {
  it("registers once with each connected host, and with one that connects later", async () => {
    const phone = makePhone([macA, macB]);
    await phone.start();
    expect(phone.heard()).toEqual([`register ${macA} token-1`, `register ${macB} token-1`]);
    await phone.comesBack();
    await phone.connect(macA, macB, macC);
    expect(phone.heard()).toEqual([`register ${macC} token-1`]);
  });

  it("registers again at each new connection, a sign that this phone is still there", async () => {
    const phone = makePhone([macA, macB]);
    await phone.start();
    phone.heard();
    await phone.connect(macA);
    await phone.connect(macA, macB);
    expect(phone.heard()).toEqual([`register ${macB} token-1`]);
  });

  it("registers when the owner allows notifications later in Settings, without asking again", async () => {
    const phone = makePhone([macA, macB]);
    phone.permission.granted = false;
    phone.answer = false;
    const stop = await phone.start();
    expect(phone.heard()).toEqual([]);
    // Android may be asked twice, and the prompt itself sends the app away and back.
    phone.permission.canAskAgain = true;
    const { asked } = phone;
    await phone.comesBack();
    expect(phone.asked).toBe(asked);
    expect(phone.heard()).toEqual([]);

    phone.permission.granted = true;
    await phone.comesBack();
    expect(phone.heard()).toEqual([`register ${macA} token-1`, `register ${macB} token-1`]);

    stop();
    phone.connected = [macC];
    await phone.comesBack();
    await phone.connect(macC);
    await phone.newToken("token-2");
    expect(phone.heard()).toEqual([]);
  });

  it("tries a host that failed again when the app returns, and leaves the other alone", async () => {
    const phone = makePhone([macA, macB]);
    phone.failing.add(macB);
    await phone.start();
    phone.heard();
    phone.failing.clear();
    await phone.comesBack();
    expect(phone.heard()).toEqual([`register ${macB} token-1`]);
    await phone.comesBack();
    expect(phone.heard()).toEqual([]);
  });

  it("tries again when the system had no token to give", async () => {
    const phone = makePhone([macA]);
    phone.tokenless = true;
    await phone.start();
    expect(phone.heard()).toEqual([]);
    // Notifications says that no alert can come, although they are allowed.
    expect(phone.reachable).toBe(false);
    phone.tokenless = false;
    await phone.comesBack();
    expect(phone.heard()).toEqual([`register ${macA} token-1`]);
    expect(phone.reachable).toBe(true);
  });

  it("registers once although the system announces the first token as a new one", async () => {
    const phone = makePhone([macA, macB]);
    phone.announces = true;
    await phone.start();
    expect(phone.heard()).toEqual([`register ${macA} token-1`, `register ${macB} token-1`]);
  });

  it("a token that comes after all makes the phone reachable", async () => {
    const phone = makePhone([macA]);
    phone.tokenless = true;
    await phone.start();
    await phone.newToken("token-2");
    expect(phone.reachable).toBe(true);
    expect(phone.heard()).toEqual([`register ${macA} token-2`]);
  });

  it("a changed token takes the old one's place on each host", async () => {
    const phone = makePhone([macA, macB]);
    await phone.start();
    phone.heard();
    await phone.newToken("token-1");
    expect(phone.heard()).toEqual([]);
    await phone.newToken("token-2");
    expect(phone.heard().toSorted()).toEqual([
      `register ${macA} token-2`,
      `register ${macB} token-2`,
      `unregister ${macA} token-1`,
      `unregister ${macB} token-1`,
    ]);
  });

  it("knows the old token of a computer until that one let it go", async () => {
    const storage = makeStorage();
    const phone = makePhone([macA], storage);
    await phone.start();
    phone.failing.add(macA);
    await phone.newToken("token-2");
    // Whether it took the new one is not known, and it holds the old one for sure.
    expect(storage.holders).toMatchObject([{ token: "token-2", older: ["token-1"] }]);
    await phone.newToken("token-3");
    phone.heard();
    await phone.remove(macA);
    // Nor is it known which of its registrations arrived.
    expect(phone.heard()).toEqual([`leave ${macA} key-3+key-2+key-1 http://${macA}`]);
  });

  it("forgets the old tokens once the computer has the new one and let them go", async () => {
    const storage = makeStorage();
    const phone = makePhone([macA], storage);
    await phone.start();
    phone.failing.add(macA);
    await phone.newToken("token-2");
    phone.failing.clear();
    phone.heard();
    await phone.comesBack();
    expect(phone.heard()).toEqual([`register ${macA} token-2`, `unregister ${macA} token-1`]);
    expect(storage.holders).toMatchObject([{ token: "token-2", leaveKey: "key-3" }]);
    expect(storage.holders[0]).not.toHaveProperty("older");
    // The registration that was cut off may still arrive, and takes the place of the last one then.
    expect(storage.holders).toMatchObject([{ olderKeys: ["key-2", "key-1"] }]);
    phone.now += 60_000;
    await phone.connect();
    await phone.connect(macA);
    expect(storage.holders).toMatchObject([{ token: "token-2", leaveKey: "key-4" }]);
    expect(storage.holders[0]).not.toHaveProperty("olderKeys");
  });

  it("tells a removed computer to end its alerts until it answers, also after a restart", async () => {
    const storage = makeStorage();
    const before = makePhone([macA, macB], storage);
    (await before.start())();

    const phone = makePhone([macB], storage);
    phone.saved = new Set([macA, macB]);
    phone.answering.clear();
    await phone.start();
    phone.heard();
    await phone.remove(macA);
    expect(phone.heard()).toEqual([`leave ${macA} key-1 http://${macA}`]);

    const later = makePhone([macB], storage);
    later.answering.clear();
    await later.start();
    expect(later.heard()).toContain(`leave ${macA} key-1 http://${macA}`);
    later.answering.add(macA);
    expect(await later.aMinuteLater()).toBe(true);
    expect(later.heard()).toEqual([`leave ${macA} key-1 http://${macA}`]);
    await later.comesBack();
    expect(await later.aMinuteLater()).toBe(false);
    expect(later.heard()).toEqual([]);
  });

  it("notes both computers that connect at once, however long the first note takes", async () => {
    const storage = makeStorage();
    const slow = Promise.withResolvers<void>();
    storage.slow = slow.promise;
    const phone = makePhone([macA, macB], storage);
    const started = phone.start();
    // Whatever does not wait for the first note is through by then.
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    slow.resolve();
    await started;
    expect(storage.holders.map(({ environmentId }) => environmentId).sort()).toEqual([macA, macB]);
  });

  it("keeps nothing of a computer that refuses the phone, and what it had of one that took it", async () => {
    const storage = makeStorage();
    const phone = makePhone([macA, macB], storage);
    phone.refusing.add(macB);
    await phone.start();
    expect(storage.holders).toMatchObject([{ environmentId: macA, leaveKey: "key-1" }]);
    phone.refusing.add(macA);
    await phone.newToken("token-2");
    expect(storage.holders).toMatchObject([{ environmentId: macA, token: "token-1" }]);
    phone.heard();
    await phone.remove(macA, macB);
    expect(phone.heard()).toEqual([`leave ${macA} key-1 http://${macA}`]);
  });

  it("makes a new key for each registration, so that one it told ends nothing later", async () => {
    const storage = makeStorage();
    const phone = makePhone([macA, macB], storage);
    (await phone.start())();
    expect(phone.given).toEqual([`${macA} key-1`, `${macB} key-2`]);
    const later = makePhone([macA], storage);
    later.keys = 7;
    await later.start();
    await later.newToken("token-2");
    expect(later.given).toEqual([`${macA} key-8`, `${macA} key-9`]);
    later.answering.clear();
    await later.remove(macA);
    later.heard();
    later.saved = new Set([macA]);
    await later.connect(macA);
    expect(later.given.at(-1)).toBe(`${macA} key-10`);
    await later.remove(macA);
    expect(later.heard()).toContain(`leave ${macA} key-10 http://${macA}`);
  });

  it("asks nothing of a computer that got no key: it drops the phone by itself", async () => {
    const storage = makeStorage();
    storage.holders = [{ environmentId: macA, token: "token-1", addresses: ["http://a"], at: 0 }];
    const phone = makePhone([macB], storage);
    await phone.start();
    expect(phone.heard()).toEqual([`register ${macB} token-1`]);
    expect(storage.holders.map(({ environmentId }) => environmentId)).toEqual([macB]);
  });

  it("ends the alerts over the connection before a computer goes, with all tokens it has", async () => {
    const storage = makeStorage();
    const phone = makePhone([macA], storage);
    await phone.start();
    phone.failing.add(macA);
    await phone.newToken("token-2");
    phone.heard();
    // The answer is lost: its key ends them after the removal.
    await phone.registration.part(macA);
    expect(phone.heard()).toEqual([`unregister ${macA} token-2`, `unregister ${macA} token-1`]);
    phone.failing.clear();
    phone.now += 60_000;
    await phone.registration.part(macA);
    expect(storage.holders).toEqual([]);
    phone.heard();
    await phone.remove(macA);
    expect(phone.heard()).toEqual([]);
    await phone.registration.part(macB);
    expect(phone.heard()).toEqual([]);
  });

  it("does not wait for a token of the system to end alerts", async () => {
    const storage = makeStorage();
    (await makePhone([macA], storage).start())();
    const phone = makePhone([macA], storage);
    phone.hangs = true;
    void phone.start();
    await phone.remove(macA);
    expect(phone.heard()).toEqual([`leave ${macA} key-1 http://${macA}`]);
  });

  it("tells every computer that goes with an account, and none before the list is read", async () => {
    const phone = makePhone([macA, macB, macC]);
    await phone.start();
    phone.heard();
    await phone.remove(macA, macB);
    expect(phone.heard().toSorted()).toEqual([
      `leave ${macA} key-1 http://${macA}`,
      `leave ${macB} key-2 http://${macB}`,
    ]);
    phone.saved = null;
    await phone.comesBack();
    expect(phone.heard()).toEqual([]);
  });

  it("does not register a removed computer again, and waits for a registration on its way", async () => {
    const phone = makePhone([macA]);
    const sent = Promise.withResolvers<void>();
    const cut = Promise.withResolvers<void>();
    phone.onRegister = () => {
      sent.resolve();
      return cut.promise;
    };
    phone.failing.add(macA);
    const started = phone.start();
    await sent.promise;
    const removed = phone.remove(macA);
    const back = phone.comesBack();
    expect(phone.heard()).toEqual([`register ${macA} token-1`]);
    cut.resolve();
    await Promise.all([started, removed, back]);
    const calls = phone.heard();
    expect(new Set(calls)).toEqual(new Set([`leave ${macA} key-1 http://${macA}`]));

    // What was cut off may still arrive there after the answer, so the phone asks once more.
    expect(await phone.aMinuteLater()).toBe(true);
    expect(phone.heard()).toEqual([`leave ${macA} key-1 http://${macA}`]);
    expect(await phone.aMinuteLater()).toBe(false);
  });

  it("gives a computer nothing that was removed while the owner was asked for alerts", async () => {
    const phone = makePhone([macA]);
    phone.permission.granted = false;
    const allowed = Promise.withResolvers<boolean>();
    phone.answer = allowed.promise;
    const started = phone.start();
    const removed = phone.remove(macA);
    allowed.resolve(true);
    await Promise.all([started, removed]);
    expect(phone.heard()).toEqual([]);
  });

  it("asks a computer that stays off less and less often, and anew when the app returns", async () => {
    const phone = makePhone([macA]);
    await phone.start();
    phone.answering.clear();
    await phone.remove(macA);
    for (let asked = 0; asked < 7; asked++) await phone.aMinuteLater();
    expect(phone.waits.splice(0)).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);
    await phone.comesBack();
    expect(phone.waits).toEqual([1]);
  });

  it("a computer that is added again gets its alerts back", async () => {
    const phone = makePhone([macA]);
    await phone.start();
    phone.answering.clear();
    await phone.remove(macA);
    phone.heard();
    phone.saved = new Set([macA]);
    await phone.connect(macA);
    await phone.comesBack();
    await phone.aMinuteLater();
    expect(phone.heard()).toEqual([`register ${macA} token-1`]);
  });

  it("ends the alerts of a computer that is switched off, and gives them back once it is on", async () => {
    const phone = makePhone([macA, macB]);
    const switched = (enabled: boolean) =>
      computersThatAlert(
        new Map([
          [macA, { enabled, confirmed: true }],
          [macB, { enabled: true, confirmed: true }],
        ]),
      );
    await phone.start();
    phone.heard();
    phone.saved = switched(false);
    await phone.connect(macB);
    await phone.comesBack();
    expect(phone.heard()).toEqual([`leave ${macA} key-1 http://${macA}`]);
    expect(await phone.aMinuteLater()).toBe(false);

    phone.saved = switched(true);
    await phone.connect(macA, macB);
    expect(phone.heard()).toEqual([`register ${macA} token-1`]);
    expect(await phone.aMinuteLater()).toBe(false);
  });

  it("gives no token to a computer before the owner said that it is theirs", () => {
    const alerting = computersThatAlert(
      new Map([
        [macA, { enabled: true, confirmed: true as const }],
        [macB, { enabled: true }],
      ]),
    );
    expect([...alerting]).toEqual([macA]);
    expect([...connectedThatAlert([macA, macB], alerting)]).toEqual([macA]);
    expect([...connectedThatAlert([macA], null)]).toEqual([]);
  });

  it("stops asking after 30 days: the computer has dropped the phone by then", async () => {
    const phone = makePhone([macA]);
    await phone.start();
    phone.answering.clear();
    await phone.remove(macA);
    phone.heard();
    phone.now += 30 * 24 * 60 * 60_000;
    await phone.comesBack();
    expect(phone.heard()).toEqual([]);
  });

  it("registers nowhere it could not take back: without the note of it no token goes out", async () => {
    const storage = makeStorage();
    storage.broken = true;
    const phone = makePhone([macA], storage);
    await phone.start();
    expect(phone.heard()).toEqual([]);
    storage.broken = false;
    await phone.comesBack();
    expect(phone.heard()).toEqual([`register ${macA} token-1`]);
  });

  it("gives no token away while alerts are not allowed", async () => {
    const phone = makePhone([macA]);
    phone.permission = { granted: false, canAskAgain: false };
    await phone.start();
    await phone.newToken("token-1");
    expect(phone.heard()).toEqual([]);

    phone.permission.granted = true;
    await phone.comesBack();
    phone.heard();
    phone.permission.granted = false;
    await phone.connect(macA, macB);
    await phone.newToken("token-2");
    expect(phone.heard()).toEqual([]);
    phone.current = "token-2";
    phone.permission.granted = true;
    await phone.comesBack();
    expect(phone.heard().toSorted()).toEqual([
      `register ${macA} token-2`,
      `register ${macB} token-2`,
      `unregister ${macA} token-1`,
    ]);
  });

  it("a tap asks while the system lets it, and registers; else only Settings can change it", async () => {
    const phone = makePhone([macA]);
    phone.permission = { granted: false, canAskAgain: false };
    await phone.start();
    expect(await phone.registration.allow()).toBe("inSettings");
    expect(phone.asked).toBe(0);

    phone.permission.canAskAgain = true;
    phone.answer = false;
    // The owner just said no: Settings must not open on top of that.
    expect(await phone.registration.allow()).toBe("refused");
    phone.permission.canAskAgain = true;
    phone.answer = null;
    expect(await phone.registration.allow()).toBe("inSettings");
    phone.answer = true;
    const registered = Promise.withResolvers<void>();
    phone.onRegister = registered.resolve;
    expect(await phone.registration.allow()).toBe("allowed");
    await registered.promise;
    expect(phone.heard()).toEqual([`register ${macA} token-1`]);
    expect(await phone.registration.allow()).toBe("inSettings");
  });
});
