import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseUrl } from "@t3tools/shared/url";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { newEnvironmentsAtom } from "../../state/harness";
import { useAtomCommand } from "../../state/use-atom-command";
import { wholeText } from "./WholeText";

/** Where this phone reaches a computer; null where nothing but its own word says which one it is. */
export const addressOf = ({
  environmentId,
  displayUrl,
  isRelayManaged,
}: {
  readonly environmentId: EnvironmentId;
  readonly displayUrl: string;
  readonly isRelayManaged: boolean;
}): string | null =>
  displayUrl === ""
    ? isRelayManaged
      ? environmentId.slice(0, 8)
      : null
    : (parseUrl(displayUrl)?.host ?? displayUrl);

/** The owner's word that a paired computer is theirs: until then it gets no tickets and no token. */
export function ConfirmComputer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const confirm = useAtomCommand(environmentCatalog.confirm, "environment confirm");
  return (
    <Button
      size="compact"
      answers={environmentId}
      label={gt({
        context: "confirms that a paired computer belongs to the user",
      })`This is mine`}
      onPress={() =>
        void confirm(environmentId).then((result) => {
          if (result._tag === "Failure") Dialog.alert(gt`Setting not saved`);
        })
      }
    />
  );
}

/** The paired computers that wait for the owner's word. Each names its address: it names itself. */
export function NewComputers() {
  const gt = useGT();
  return useAtomValue(newEnvironmentsAtom).map((environment) => {
    const { environmentId, environmentLabel } = environment;
    const address = addressOf(environment);
    if (address === null) return null;
    return (
      <View
        key={environmentId}
        className="flex-row items-center gap-3 rounded-2xl bg-grouped-card px-3.5 py-3"
      >
        <View className="min-w-0 flex-1">
          <AppText className="text-sm text-foreground">
            {gt`New computer: ${{ computer: wholeText(environmentLabel) }}`}
          </AppText>
          <AppText className="text-sm text-foreground-secondary">{address}</AppText>
        </View>
        <ConfirmComputer environmentId={environmentId} />
      </View>
    );
  });
}
