import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { CcdPlanCard } from "./CcdPlanCard";

it("shows how far the pinned plan is", async () => {
  await using screen = await render(
    <CcdPlanCard
      plan={{
        type: "turn.plan",
        items: [
          { content: "Read the spec", status: "completed" },
          { content: "Write the card", status: "in_progress" },
        ],
      }}
    />,
  );
  await expect.element(screen.getByText("1/2")).toBeVisible();
  expect(
    [...screen.container.querySelectorAll<HTMLElement>("[data-ccd-plan-status]")].map(
      (row) => row.dataset.ccdPlanStatus,
    ),
  ).toEqual(["completed", "in_progress"]);
});
