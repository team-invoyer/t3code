import { RegistryContext } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TicketError, type TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { clearClientComments, useClientComment } from "./useClientComment";

const HOME = EnvironmentId.make("mac-b");
const OTHER = EnvironmentId.make("mac-a");
type Answer = AtomCommandResult<TicketWriteResult, unknown>;
const written = (outcome: TicketWriteResult["outcome"]): Answer =>
  AsyncResult.success({ outcome, message: "Timed out.", code: "ABC-160" });

function setup() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const registry = AtomRegistry.make();
  const requests: object[] = [];
  const answers: ((answer: Answer) => void)[] = [];
  const told = { posted: 0, reread: 0 };
  let crash: (cause: unknown) => void = () => {};
  let current: ReturnType<typeof useClientComment>;
  function Probe(props: {
    readonly code: string;
    readonly on: boolean;
    readonly computer: EnvironmentId;
  }) {
    current = useClientComment(
      { environmentId: props.computer, code: props.code },
      {
        canPost: props.on,
        postComment: (target) => {
          requests.push(target);
          return new Promise((resolve, reject) => {
            answers.push(resolve);
            crash = reject;
          });
        },
        onPosted: () => (told.posted += 1),
        reread: () => (told.reread += 1),
      },
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (code = "ABC-160", on = true, computer = HOME) =>
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <Probe code={code} on={on} computer={computer} />
        </RegistryContext>,
      ),
    );
  show();
  return {
    get now() {
      return current;
    },
    registry,
    requests,
    told,
    show,
    act: (work: () => void) => act(work),
    type: (text: string) => act(() => current.setText(text)),
    settle: (result: Answer) => act(async () => answers.shift()!(result)),
    crash: () => act(async () => crash(new Error("broken"))),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}
const post = (text: string) => ({ environmentId: HOME, input: { code: "ABC-160", text } });

it("posts once for two quick taps, on the ticket's computer", async () => {
  using sheet = setup();
  expect(sheet.now.post).toBeNull();
  sheet.type(" Done today. ");
  const tap = sheet.now.post!;
  sheet.act(() => {
    tap();
    tap();
  });
  expect(sheet.requests).toEqual([post("Done today.")]);
  expect(sheet.now).toMatchObject({ posting: true, post: null });
  await sheet.settle(written("confirmed"));
  expect(sheet.told).toEqual({ posted: 1, reread: 1 });
  expect(sheet.now).toMatchObject({ text: "", note: null });
});

it.each<readonly [string, Answer]>([
  ["Invoyer does not confirm it", written("not_confirmed")],
  ["the reply is lost", AsyncResult.failure(Cause.interrupt())],
])("leaves nothing to post a second time when %s", async (_, result) => {
  using sheet = setup();
  sheet.type("Done today.");
  const tap = sheet.now.post!;
  sheet.act(tap);
  await sheet.settle(result);
  expect(sheet.now.text).toBe("");
  expect(sheet.now.note).toContain("Check Invoyer before posting again.");
  expect(sheet.told).toEqual({ posted: 0, reread: 1 });
  sheet.act(tap);
  expect(sheet.requests).toHaveLength(1);
});

it("keeps the text when Invoyer refuses it", async () => {
  using sheet = setup();
  sheet.type("Done today.");
  sheet.act(sheet.now.post!);
  await sheet.settle(
    AsyncResult.failure(
      Cause.fail(new TicketError({ operation: "comment", reason: "rejected", detail: "Closed." })),
    ),
  );
  expect(sheet.now).toMatchObject({ text: "Done today.", note: "Not posted: Closed." });
  expect(sheet.now.post).not.toBeNull();
});

it("posts nothing without a connection, and keeps each ticket's text to itself", () => {
  using sheet = setup();
  sheet.type("Done today.");
  sheet.show("ABC-160", false);
  expect(sheet.now).toMatchObject({ post: null, text: "Done today." });
  sheet.show("ABC-161");
  expect(sheet.now.text).toBe("");
  sheet.show("ABC-160");
  expect(sheet.now.text).toBe("Done today.");
  expect(sheet.requests).toEqual([]);
});

it("keeps a text for the computer it was written for", () => {
  using sheet = setup();
  sheet.type("Done today.");
  sheet.show("ABC-160", true, OTHER);
  expect(sheet.now).toMatchObject({ text: "", post: null });
  sheet.type("Other client.");
  sheet.show();
  expect(sheet.now.text).toBe("Done today.");
});

it("forgets the texts of a computer that is removed", () => {
  using sheet = setup();
  sheet.type("Done today.");
  sheet.show("ABC-160", true, OTHER);
  sheet.type("Other client.");
  sheet.act(() => clearClientComments(sheet.registry, HOME));
  expect(sheet.now.text).toBe("Other client.");
  sheet.show();
  expect(sheet.now.text).toBe("");
});

it("brings no text of a removed computer back when its answer comes late", async () => {
  using sheet = setup();
  const late: ReadonlyArray<Answer> = [
    AsyncResult.failure(
      Cause.fail(
        new TicketError({ operation: "comment", reason: "unreachable", detail: "Offline." }),
      ),
    ),
    written("not_confirmed"),
  ];
  for (const answer of late) {
    sheet.type("For the client.");
    sheet.act(() => sheet.now.post!());
    sheet.act(() => clearClientComments(sheet.registry, HOME));
    await sheet.settle(answer);
    expect(sheet.now).toMatchObject({ text: "", note: null, posting: false });
  }
});

it("is never stuck on posting, and does not offer what may have been posted", async () => {
  using sheet = setup();
  sheet.type("Done today.");
  sheet.act(sheet.now.post!);
  await sheet.crash();
  expect(sheet.now).toMatchObject({ posting: false, text: "" });
  expect(sheet.now.note).toContain("Check Invoyer");
});
