import { mSource } from "gt-react-native";
import { expect, it } from "vite-plus/test";

import { asideLabel } from "./asideLabel";

const NOW = Date.parse("2026-12-29T18:00:00.000Z");
/** Like the app's: the day only where it is not the day of `nowMs`. */
const formatTime = (iso: string, nowMs: number) => {
  const time = iso.slice(11, 16);
  return iso.slice(0, 10) === new Date(nowMs).toISOString().slice(0, 10)
    ? time
    : `${iso.slice(5, 10)} ${time}`;
};
const label = (until: string) => asideLabel(until, NOW, formatTime, mSource);

it("says until when a chat is put aside, with the day only where the time is not enough", () => {
  expect(label("2026-12-29T21:00:00.000Z")).toBe("Later, until 21:00");
  expect(label("2026-12-30T08:00:00.000Z")).toBe("Later, until 08:00");
  expect(label("2026-12-30T19:00:00.000Z")).toBe("Later, until 12-30 19:00");
  expect(label("2027-01-04T08:00:00.000Z")).toBe("Later, until 01-04 08:00");
});

it("names no time that is over, or that never comes", () => {
  expect(label("2026-12-29T17:59:00.000Z")).toBe("Later");
  expect(label("9999-12-31T23:59:59.999Z")).toBe("Later");
  expect(label("not a date")).toBe("Later");
});
