import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import { describe, expect, it } from "vite-plus/test";

import { makeHarnessPushRegistration } from "./harnessPushRegistration.logic";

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

/** A phone whose owner, system and hosts answer as the test says. */
const makePhone = (hosts: ReadonlyArray<EnvironmentId>) => {
  const connections = listeners<Iterable<EnvironmentId>>();
  const returns = listeners<void>();
  const tokens = listeners<string>();
  const phone = {
    permission: { granted: true, canAskAgain: true },
    /** What the owner answers when asked; null when the prompt fails. */
    answer: true as boolean | null,
    asked: 0,
    connected: hosts,
    /** The system has no device token to give, as without a network. */
    tokenless: false,
    /** The first token also comes as an event, before the app has its answer. */
    announces: false,
    failing: new Set<EnvironmentId>(),
    /** What the registration last said about alerts reaching this phone. */
    reachable: null as boolean | null,
    calls: [] as Array<string>,
    onRegister: () => {},
  };
  let first: unknown;
  const registration = makeHarnessPushRegistration({
    connected: () => phone.connected,
    onConnected: (listener) => {
      first = listener(phone.connected);
      return connections.add(listener);
    },
    onReturn: returns.add,
    onToken: tokens.add,
    permission: () => Promise.resolve({ ...phone.permission }),
    ask: () => {
      if (phone.permission.granted) return Promise.resolve(true);
      if (!phone.permission.canAskAgain) return Promise.resolve(false);
      phone.asked++;
      if (phone.answer !== null) {
        phone.permission = { granted: phone.answer, canAskAgain: false };
      }
      return Promise.resolve(phone.answer);
    },
    token: async () => {
      if (phone.tokenless) throw new Error("no token");
      if (phone.announces) await tokens.tell("token-1");
      return "token-1";
    },
    onReachable: (reachable) => {
      phone.reachable = reachable;
    },
    device: (token) => Promise.resolve(device(token)),
    register: (host, { token }) => {
      phone.calls.push(`register ${host} ${token}`);
      phone.onRegister();
      return Promise.resolve(!phone.failing.has(host));
    },
    unregister: (host, token) => {
      phone.calls.push(`unregister ${host} ${token}`);
      return Promise.resolve();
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
    /** The app starts; the answer stops it. */
    start: async () => {
      const stop = registration.install();
      await first;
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

  it("leaves a host before it is removed, and only one that holds the token", async () => {
    const phone = makePhone([macA, macB]);
    phone.failing.add(macB);
    await phone.start();
    phone.heard();
    await phone.registration.leave(macB);
    await phone.registration.leave(macA);
    await phone.registration.leave(macA);
    expect(phone.heard()).toEqual([`unregister ${macA} token-1`]);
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
