import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import type { CcdTurnState } from "../../ccdTurn";
import { CcdTurnShelf } from "./CcdTurnShelf";

const STATE: CcdTurnState = {
  plan: {
    type: "turn.plan",
    items: [
      { content: "Read the spec", status: "completed" },
      { content: "Write the card", status: "in_progress" },
    ],
  },
  wrapUp: {
    type: "turn.wrapUp",
    itemId: "item-9",
    recap: "The card is built. Nothing is pushed.",
    ask: "Commit it?",
    actions: [{ label: "Commit" }, { label: "Not now" }],
  },
  notices: [],
};

describe("CcdTurnShelf", () => {
  it("shows the plan and sends one click's label once", async () => {
    let fail: (error: Error) => void = () => {};
    const onReply = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    await using screen = await render(<CcdTurnShelf state={STATE} onReply={onReply} />);
    await expect.element(page.getByText("1/2")).toBeVisible();
    expect(
      [...screen.container.querySelectorAll<HTMLElement>("[data-ccd-plan-status]")].map(
        (row) => row.dataset.ccdPlanStatus,
      ),
    ).toEqual(["completed", "in_progress"]);
    await expect.element(page.getByText("Commit it?")).toBeVisible();

    const commit = page.getByRole("button", { name: "Commit" });
    await userEvent.dblClick(commit);
    await expect.element(commit).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Not now" })).toBeDisabled();
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith("Commit");

    fail(new Error("offline"));
    await expect.element(page.getByRole("alert")).toHaveTextContent("offline");
    await expect.element(commit).toBeEnabled();
  });

  it("draws nothing without a plan or wrap-up, and no live buttons for a read-only client", async () => {
    await using screen = await render(
      <CcdTurnShelf state={{ plan: null, wrapUp: null, notices: [] }} onReply={vi.fn()} />,
    );
    expect(screen.container.querySelector("[data-ccd-turn-shelf]")).toBeNull();
    await screen.rerender(<CcdTurnShelf state={STATE} onReply={null} />);
    await expect.element(page.getByRole("button", { name: "Commit" })).toBeDisabled();
  });
});
