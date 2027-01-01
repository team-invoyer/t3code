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
  return useAtomValue(newEnvironmentsAtom).map(
    ({ environmentId, environmentLabel, displayUrl, isRelayManaged }) => {
      const address =
        displayUrl === ""
          ? isRelayManaged
            ? environmentId.slice(0, 8)
            : null
          : (parseUrl(displayUrl)?.host ?? displayUrl);
      return (
        <View
          key={environmentId}
          className="flex-row items-center gap-3 rounded-2xl bg-grouped-card px-3.5 py-3"
        >
          <AppText className="min-w-0 flex-1 text-sm text-foreground">
            {gt`New computer: ${{ computer: [environmentLabel, address].filter(Boolean).join(" · ") }}`}
          </AppText>
          <ConfirmComputer environmentId={environmentId} />
        </View>
      );
    },
  );
}
