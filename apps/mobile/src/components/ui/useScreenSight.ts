import { NavigationContext } from "@react-navigation/native";
import { use } from "react";
import { AppState } from "react-native";

import type { ScreenSight } from "./screenSight";

/** Of the screen a component stands on. */
export const useScreenSight = (): ScreenSight => ({
  navigation: use(NavigationContext),
  app: AppState,
});
