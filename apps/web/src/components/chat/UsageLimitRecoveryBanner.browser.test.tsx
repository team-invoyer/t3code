import { RunId } from "@t3tools/contracts/baseSchemas";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useUsageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

function Description(props: { errorCode: string; stopRequested: boolean }) {
  const item = useUsageLimitRecoveryBannerItem({
    runId: RunId.make("run-1"),
    ...props,
    resetAt: null,
    isRetry: false,
    stoppedAt: "2026-12-22T10:00:00.000Z",
    settled: false,
    requestPending: false,
    snoozedUntil: null,
    recovery: null,
    timestampFormat: "24-hour",
    onChange: () => Promise.resolve(),
  });
  return <p>{item?.description}</p>;
}

const manual = "Reset time unavailable; retry manually";

it.each([
  [
    "that its session waits out",
    WAITS_FOR_PROVIDER_CODE,
    false,
    "This session waits and continues by itself once an account has room.",
  ],
  ["whose session was stopped while it waited", WAITS_FOR_PROVIDER_CODE, true, manual],
  ["that ended the session", "api_error", false, manual],
])("a usage limit %s says how it goes on", async (_, errorCode, stopRequested, description) => {
  await using screen = await render(
    <Description errorCode={errorCode} stopRequested={stopRequested} />,
  );
  await expect.element(screen.getByText(description)).toBeVisible();
});
