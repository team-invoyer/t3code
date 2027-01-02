import * as Schema from "effect/Schema";

import { writeLocalStorageValue } from "../hooks/useLocalStorage";

export function markWrappedOpened() {
  writeLocalStorageValue("t3code:wrapped-2026-opened", true, false, Schema.Boolean);
}
