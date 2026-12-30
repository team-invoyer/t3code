import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { part, plural, useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";

/** What to look at when no computer answers, and the way to ask again. */
export function ConnectionLine({ computers }: { readonly computers: ReadonlyArray<Computer> }) {
  const gt = useGT();
  const retry = useRetryEnvironment();
  const [first = "", second = ""] = computers.map(({ name }) => name);
  return (
    <View className="flex-row items-center gap-3 rounded-2xl bg-grouped-card px-3.5 py-3">
      <AppText className="min-w-0 flex-1 text-sm text-foreground">
        {gt`${plural({ count: computers.length }, { "=1": part`Is ${{ first }} awake, and is Tailscale on?`, "=2": part`Are ${{ first }} and ${{ second }} awake, and is Tailscale on?`, other: part`Are the computers awake, and is Tailscale on?` })}`}
      </AppText>
      <Button
        size="compact"
        label={gt`Try again`}
        onPress={() => {
          for (const { environmentId } of computers) void retry(environmentId);
        }}
      />
    </View>
  );
}
