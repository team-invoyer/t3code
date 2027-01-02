import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { SplitButton } from "../../components/ui/SplitButton";
import {
  PR_ACTION_ICONS,
  pullRequestActionLabel,
  pullRequestNextAction,
} from "./pullRequestActions";
import type { PullRequestParams } from "./usePullRequestDiff";
import { usePullRequestAction } from "./usePullRequestAction";
import type { PullRequestStackState } from "./usePullRequestStack";

/** No merge, auto-merge or stack merge here; see pullRequestNextAction. */
export function PullRequestMergeControls(props: {
  readonly pr: PullRequestDetail;
  readonly params: PullRequestParams;
  readonly stack: PullRequestStackState;
}) {
  const gt = useGT();
  const m = useMessages();
  const stateAction = usePullRequestAction(props.params, props.pr);
  const action = pullRequestNextAction(props.pr);
  if (action === null || !(stateAction.busy || stateAction.available(action))) return null;
  return (
    <View className="gap-2 border-t border-border-subtle p-3">
      <SplitButton
        label={
          stateAction.busy
            ? gt`Working…`
            : pullRequestActionLabel(
                action,
                sourceControlClients.get(props.pr.provider).changeRequest,
                m,
              )
        }
        icon={PR_ACTION_ICONS[action]}
        disabled={stateAction.busy}
        loading={stateAction.busy}
        onPress={() => void stateAction.perform(action)}
        menuTitle=""
        actions={[]}
        onPressAction={() => {}}
      />
    </View>
  );
}
