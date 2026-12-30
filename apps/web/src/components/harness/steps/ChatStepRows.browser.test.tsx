import { RegistryContext } from "@effect/atom-react";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { environmentSession } from "~/state/session";
import { makeThreadFixture } from "~/test-fixtures";

import { chatStep } from "../../../../test/chatSteps";
import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { chosenComputerAtom, pickedComputerAtom } from "../computers";
import { ChatStepRows } from "./ChatStepRows";

const ASK: HarnessNextStep = {
  kind: "ask",
  ask: "Start the test now?",
  recap: "",
  actions: ["Start test"],
  canMerge: false,
};
const chatOn = (environmentId: EnvironmentId, step: HarnessNextStep) => {
  const id = ThreadId.make(`chat on ${environmentId}`);
  return { shell: makeThreadFixture({ id, environmentId, title: id }), chat: chatStep(id, step) };
};
/** One waiting chat on each computer; the owner may answer on both. */
function setup(known: Parameters<typeof knownComputers>[0], step: HarnessNextStep = ASK) {
  const mayOperate = AsyncResult.success({
    authenticated: true,
    scopes: AuthStandardClientScopes,
  });
  const registry = knownComputers(known, [
    [environmentSession.sessionStateAtom(MAC_A), mayOperate],
    [environmentSession.sessionStateAtom(MAC_B), mayOperate],
    [pickedComputerAtom, null],
  ]);
  const chats =
    known.b === undefined ? [chatOn(MAC_A, step)] : [MAC_A, MAC_B].map((on) => chatOn(on, step));
  const ui = (
    <RegistryContext value={registry}>
      <ChatStepRows chats={chats} />
    </RegistryContext>
  );
  return { ui, registry };
}
const inRow = (container: Element, on: EnvironmentId) =>
  page.elementLocator(container.querySelector(`[data-harness-chat-step="chat on ${on}"]`)!);

describe("the rows of waiting chats with several computers", () => {
  it.each([
    [{ a: "connected", b: "backoff" }, [true, false], ["Mac A", "Mac B · not connected"]],
    [{ a: "backoff", b: "connected" }, [false, true], ["Mac A · not connected", "Mac B"]],
  ] as const)(
    "switch off only the buttons of the computer that is off: %j",
    async (known, on, names) => {
      await using screen = await render(setup(known).ui);
      for (const [index, id] of [MAC_A, MAC_B].entries()) {
        const row = inRow(screen.container, id);
        const button = row.getByRole("button", { name: "Start test" });
        await (on[index]
          ? expect.element(button).toBeEnabled()
          : expect.element(button).toBeDisabled());
        await expect.element(row.getByText(names[index]!, { exact: true })).toBeVisible();
      }
    },
  );

  it("say nothing about a computer with only one", async () => {
    await using screen = await render(setup({ a: "backoff" }).ui);
    await expect.element(page.getByRole("button", { name: "Start test" })).toBeEnabled();
    expect(screen.container.querySelector("[data-harness-row-computer]")).toBeNull();
  });

  it("offer an answer only where the chat itself asks", async () => {
    const asks = (from?: { readonly threadId: string; readonly title: string }) =>
      setup(
        { a: "connected" },
        {
          kind: "request",
          request: "questions",
          questions: 1,
          signoff: null,
          ...(from === undefined ? {} : { from }),
        },
      ).ui;
    await using screen = await render(asks());
    await expect.element(page.getByRole("button", { name: "Answer" })).toBeEnabled();
    await screen.rerender(asks({ threadId: "unit", title: "Shelves unit" }));
    await expect.element(page.getByRole("button", { name: "Open chat" })).toBeEnabled();
  });

  it("lead to the units board of the chat's own computer", async () => {
    const { ui, registry } = setup(
      { a: "connected", b: "connected" },
      { kind: "units", titles: ["Unit 1"] },
    );
    await using screen = await render(ui);
    await userEvent.click(inRow(screen.container, MAC_B).getByRole("link", { name: "See them" }));
    await vi.waitFor(() => expect(registry.get(chosenComputerAtom)).toBe(MAC_B));
  });
});
