import * as Effect from "effect/Effect";

import * as ProcessRunner from "../../processRunner.ts";

/** Seconds since the last key or mouse input; null when unknown or not on a Mac. */
export const macIdleSeconds = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const { stdout } = yield* runner.run({
    command: "/usr/sbin/ioreg",
    args: ["-c", "IOHIDSystem", "-r", "-d", "1", "-k", "HIDIdleTime"],
    timeout: "5 seconds",
  });
  const nanoseconds = /"HIDIdleTime" = (\d+)/u.exec(stdout)?.[1];
  return nanoseconds === undefined ? null : Math.floor(Number(nanoseconds) / 1e9);
}).pipe(Effect.orElseSucceed(() => null));
