import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import { passOverRequest } from "./overRequest";

const refused = (message: string) => AsyncResult.failure(Cause.fail(new Error(message)));

it("finds no fault in a request that was answered elsewhere, and in nothing else", () => {
  expect(passOverRequest(refused("This request has already been answered."))._tag).toBe("Success");
  const lost = refused("Mac A did not answer.");
  expect(passOverRequest(lost)).toBe(lost);
  const answered = AsyncResult.success(1);
  expect(passOverRequest(answered)).toBe(answered);
});
