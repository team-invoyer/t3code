import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { leaveHarnessHost } from "./harnessPushLeave";

const holder = {
  environmentId: EnvironmentId.make("mac-a"),
  leaveKeys: ["key-1"],
  addresses: ["http://10.0.0.2:3773", "https://mac-a.example.com"],
};
type Machine = { readonly id: string; readonly status?: number };

/** What the machines at these addresses were asked, and whether the phone may forget the first. */
const leave = Effect.fnUntraced(function* (
  machines: Readonly<Record<string, Machine>>,
  addresses = holder.addresses,
  leaveKeys = holder.leaveKeys,
) {
  const posts: Array<string> = [];
  const asked = new Set<string>();
  const client = HttpClient.make((request, url) => {
    asked.add(url.origin);
    const machine = machines[url.origin];
    if (machine === undefined) {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "No route." }),
        }),
      );
    }
    if (request.method === "GET") {
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json(descriptorOf(machine.id))),
      );
    }
    const body =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
    posts.push(`${url.href} ${body}`);
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response(null, { status: machine.status ?? 204 })),
    );
  });
  const left = yield* leaveHarnessHost({ ...holder, addresses, leaveKeys }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
  );
  return { left, posts, asked: [...asked] };
});

const descriptorOf = (environmentId: string) => ({
  environmentId,
  label: "Mac A",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.1.18",
  capabilities: { repositoryIdentity: true },
});

describe("leaving a computer that is gone from the app", () => {
  it.effect("asks at the first secure address that answers", () =>
    Effect.gen(function* () {
      expect(yield* leave({ "https://mac-a.example.com": { id: "mac-a" } })).toMatchObject({
        left: true,
        posts: [`https://mac-a.example.com/api/harness/push/leave {"leaveKey":"key-1"}`],
      });
      const both = {
        "https://a.example.com": { id: "mac-a" },
        "https://b.example.com": { id: "mac-a" },
      };
      expect((yield* leave(both, Object.keys(both))).posts).toHaveLength(1);
    }),
  );

  it.effect("tells it at its plain address too, but takes no answer from there for its own", () =>
    Effect.gen(function* () {
      const [plain, secure] = holder.addresses as [string, string];
      expect(yield* leave({ [plain]: { id: "mac-a" } })).toMatchObject({
        left: false,
        posts: [expect.stringContaining(plain)],
      });
      expect(yield* leave({ [plain]: { id: "mac-a" }, [secure]: { id: "mac-a" } })).toMatchObject({
        left: true,
        posts: [expect.stringContaining(plain), expect.stringContaining(secure)],
      });
    }),
  );

  it.effect("tells its key to no other plain address, where anyone could ask for it", () =>
    Effect.gen(function* () {
      const [plain, secure] = holder.addresses as [string, string];
      const other = "http://192.168.1.9:3773";
      const both = { [plain]: { id: "mac-a" }, [secure]: { id: "mac-a" } };
      expect(yield* leave(both, [other, plain])).toEqual({
        left: false,
        posts: [],
        asked: [other],
      });
      expect(yield* leave(both, [other, plain, secure])).toMatchObject({
        left: true,
        posts: [expect.stringContaining(secure)],
        asked: [other, secure],
      });
    }),
  );

  it.effect("ends the alerts with every key the computer may have", () =>
    Effect.gen(function* () {
      const [, secure] = holder.addresses as [string, string];
      const told = yield* leave({ [secure]: { id: "mac-a" } }, [secure], ["key-2", "key-1"]);
      expect(told).toMatchObject({
        left: true,
        posts: [expect.stringContaining("key-2"), expect.stringContaining("key-1")],
      });
    }),
  );

  it.effect("tells another machine at an old address nothing", () =>
    Effect.gen(function* () {
      expect(yield* leave({ "http://10.0.0.2:3773": { id: "mac-b" } })).toMatchObject({
        left: false,
        posts: [],
      });
    }),
  );

  it.effect("goes on asking while the computer is off, or does not know the question", () =>
    Effect.gen(function* () {
      expect((yield* leave({})).left).toBe(false);
      expect(
        (yield* leave({ "https://mac-a.example.com": { id: "mac-a", status: 404 } })).left,
      ).toBe(false);
    }),
  );
});
