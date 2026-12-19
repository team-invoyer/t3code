import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import type { CouncilDecision } from "./councilModel";
import { CouncilView } from "./CouncilView";
import { MOCK_COUNCIL_REVIEW } from "./harnessCouncilMock";

function wideContainer() {
  const container = document.createElement("div");
  container.style.width = "1170px";
  container.style.display = "flex";
  document.body.append(container);
  return container;
}

describe("Council", () => {
  it("records Agree and Reopen on a rejected finding only when clicked", async () => {
    const onDecide = vi.fn<(id: string, decision: CouncilDecision) => void>();
    await using screen = await render(
      <CouncilView review={MOCK_COUNCIL_REVIEW} decisions={{}} onDecide={onDecide} />,
      { router: "/council", container: wideContainer() },
    );
    await expect.element(screen.getByText("Was Opus right to reject this?")).toBeVisible();
    expect(onDecide).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(onDecide).toHaveBeenCalledTimes(1);
    expect(onDecide).toHaveBeenLastCalledWith("f-cent", "reopen");

    await userEvent.click(screen.getByRole("button", { name: "Agree" }));
    expect(onDecide).toHaveBeenCalledTimes(2);
    expect(onDecide).toHaveBeenLastCalledWith("f-cent", "agree");

    await screen.rerender(
      <CouncilView
        review={MOCK_COUNCIL_REVIEW}
        decisions={{ "f-cent": "agree" }}
        onDecide={onDecide}
      />,
    );
    await expect.element(screen.getByText("Rejected · you agreed")).toBeVisible();
    await expect
      .element(screen.getByText("Was Opus right to reject this?"))
      .not.toBeInTheDocument();
  });

  it("switches the lens detail from the lens list", async () => {
    await using screen = await render(
      <CouncilView review={MOCK_COUNCIL_REVIEW} decisions={{}} onDecide={() => {}} />,
      { router: "/council", container: wideContainer() },
    );
    await userEvent.click(screen.getByRole("button", { name: /Test quality/ }));
    await expect.element(screen.getByText("Lens 4 of 4 · Fable · read-only")).toBeVisible();
    await expect
      .element(screen.getByText("Was Opus right to reject this?"))
      .not.toBeInTheDocument();
  });
});
