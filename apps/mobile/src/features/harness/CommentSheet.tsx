import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { computersAtom, harnessCommands, harnessQueries } from "../../state/harness";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ticketName, useTicketTitle } from "./TicketName";
import { useClientComment } from "./useClientComment";

/** Writes to the ticket's client. The server posts nothing else, so there is no switch. */
export function CommentSheet({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly code: string;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { code } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const computers = useAtomValue(computersAtom);
  const computer = computers.find((one) => one.environmentId === environmentId);
  const connected = computer?.connected === true;
  const mayPost = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthAccessWriteScope);
  const comment = useClientComment(
    { environmentId, code },
    {
      canPost: connected && mayPost,
      postComment: useAtomCommand(harnessCommands.postComment, { reportFailure: false }),
      onPosted: () => {
        if (navigation.isFocused()) navigation.goBack();
      },
      reread: useAtomRefresh(harnessQueries.comments({ environmentId, input: { code } })),
    },
  );
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`Comment`}
          subtitle={ticketName(code, useTicketTitle(environmentId, code))}
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say that it was not confirmed.
          dismissDisabled={comment.posting}
        />
      }
      footer={
        <Button
          fullWidth
          tone="primary"
          answers={code}
          label={gt({ context: "verb, posts a comment" })`Post`}
          loading={comment.posting}
          disabled={comment.post === null}
          onPress={() => comment.post?.()}
        />
      }
    >
      <AppTextInput
        multiline
        autoFocus
        className="min-h-32"
        style={{ textAlignVertical: "top" }}
        accessibilityLabel={gt`Comment to the client`}
        placeholder={gt`Write to the client…`}
        editable={!comment.posting}
        value={comment.text}
        onChangeText={comment.setText}
      />
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name="exclamationmark.triangle"
          size={14}
          tintColorClassName="accent-warning-foreground"
        />
        <AppText className="shrink text-sm font-t3-medium text-warning-foreground">
          {[
            gt`Visible to client`,
            computers.length > 1 && computer !== undefined
              ? gt`posted by ${{ computer: computer.name }}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </AppText>
      </View>
      {comment.note === null ? null : <Notice tone="warning" message={comment.note} />}
      {connected ? null : (
        <AppText className="text-sm text-foreground-muted">
          {gt`Not connected. Your text stays here.`}
        </AppText>
      )}
      {connected && denied ? (
        <AppText className="text-sm text-foreground-muted">
          {gt`This phone may only read. Pair it again with full access.`}
        </AppText>
      ) : null}
    </FitSheet>
  );
}
