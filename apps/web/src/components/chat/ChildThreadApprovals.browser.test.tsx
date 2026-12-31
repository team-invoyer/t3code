import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({ respond: vi.fn(), approvalsAtom: null as unknown }));

vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.respond }));
vi.mock("../../state/threads", () => ({ threadEnvironment: { respondToApproval: {} } }));
vi.mock("../harness/steps/nextSteps", () => ({
  childThreadApprovalsAtom: () => state.approvalsAtom,
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";

function setup(over: Partial<ChildThreadApproval["approval"]> = {}, title = "Compile task") {
  state.respond.mockReset();
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Child environment offline"))))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const thread = {
    environmentId: EnvironmentId.make("child-env"),
    threadId: ThreadId.make("child"),
  };
  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread,
      title,
      approval: {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        detail: "Run compiler",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
        ...over,
      },
    },
  ]);
  return thread;
}

it("calls it no fault when another window decided first", async () => {
  const thread = setup();
  const over = new Error("This request has already been answered.");
  state.respond.mockReset().mockResolvedValueOnce(AsyncResult.failure(Cause.fail(over)));
  await using screen = await render(
    <ChildThreadApprovals threadRef={thread} onOpenThread={() => {}} />,
  );
  const allow = screen.getByRole("button", { name: "Allow once" });
  await allow.click();
  expect(state.respond).toHaveBeenCalledOnce();
  await expect.element(allow).toBeEnabled();
  expect(screen.getByText(over.message).query()).toBeNull();
});

it("shows a failed decision and clears the error when the user retries", async () => {
  const thread = setup();
  await using screen = await render(
    <ChildThreadApprovals threadRef={thread} onOpenThread={() => {}} />,
  );
  await screen.getByRole("button", { name: "Allow once", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Child environment offline");
  await screen.getByRole("button", { name: "Allow once", exact: true }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("sends one answer for two quick clicks, and none after it was given", async () => {
  const thread = setup();
  state.respond.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(
    <ChildThreadApprovals threadRef={thread} onOpenThread={() => {}} />,
  );
  // The status list finds the card by it.
  await expect
    .element(screen.getByRole("region", { name: "Approval from Compile task" }))
    .toHaveAttribute("data-child-approval", thread.threadId);
  const button = (name: string) =>
    screen.getByRole("button", { name, exact: true }).element() as HTMLButtonElement;
  await act(() => {
    button("Allow once").click();
    button("Deny").click();
  });
  await expect.element(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
  expect(state.respond.mock.calls.map(([{ input }]) => input.decision)).toEqual(["accept"]);
});

it("leads to a sub-session whose card can't be answered any more", async () => {
  const thread = setup({ responseCapability: "not_resumable" }, "Smoke test of the prices");
  const opened: unknown[] = [];
  await using screen = await render(
    <ChildThreadApprovals threadRef={thread} onOpenThread={(...to) => opened.push(to)} />,
  );
  await expect
    .element(screen.getByRole("region", { name: "Approval from Test of the prices" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeDisabled();
  await screen.getByRole("button", { name: "Open the sub-session" }).click();
  expect(opened).toEqual([[thread.threadId, thread.environmentId]]);
});
