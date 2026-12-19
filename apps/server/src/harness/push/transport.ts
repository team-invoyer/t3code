// APNs answers only over HTTP/2, which Effect's HttpClient does not speak; node:http2 is the client.
import * as NodeHttp2 from "node:http2";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { type PushRequest, PushTransport, PushTransportError } from "./senders.ts";

const TIMEOUT_MS = 15_000;

const http2Post = (request: PushRequest) =>
  Effect.callback<{ status: number; body: string }, PushTransportError>((resumeOnce) => {
    const url = new URL(request.url);
    let settled = false;
    const resume = (
      result: Effect.Effect<{ status: number; body: string }, PushTransportError>,
    ) => {
      if (settled) return;
      settled = true;
      session.close();
      resumeOnce(result);
    };
    const fail = (detail: string) =>
      resume(Effect.fail(new PushTransportError({ url: url.origin, detail })));
    const session = NodeHttp2.connect(url.origin);
    session.setTimeout(TIMEOUT_MS, () => fail("timed out"));
    session.on("error", (error) => fail(error.message));
    const stream = session.request({
      ":method": "POST",
      ":path": `${url.pathname}${url.search}`,
      ...request.headers,
    });
    let status = 0;
    let body = "";
    stream.setEncoding("utf8");
    stream.on("response", (headers) => {
      status = Number(headers[":status"] ?? 0);
    });
    stream.on("data", (chunk: string) => {
      body += chunk;
    });
    stream.on("end", () => resume(Effect.succeed({ status, body })));
    stream.on("error", (error) => fail(error.message));
    stream.end(request.body);
    return Effect.sync(() => session.destroy());
  });

export const layer = Layer.effect(
  PushTransport,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const httpsPost = (request: PushRequest) =>
      client
        .execute(
          HttpClientRequest.post(request.url).pipe(
            HttpClientRequest.setHeaders(request.headers),
            HttpClientRequest.bodyText(
              request.body,
              request.headers["content-type"] ?? "application/json",
            ),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (body) => ({ status: response.status, body })),
          ),
          Effect.timeout(TIMEOUT_MS),
          Effect.mapError(
            (error) =>
              new PushTransportError({ url: new URL(request.url).origin, detail: error.message }),
          ),
        );
    return PushTransport.of({
      send: Effect.fn("PushTransport.send")(function* (request) {
        return yield* request.http2 ? http2Post(request) : httpsPost(request);
      }),
    });
  }),
);
