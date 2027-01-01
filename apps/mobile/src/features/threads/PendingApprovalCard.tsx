import { ownerText } from "@t3tools/shared/ownerText";
import { Button } from "../../components/ui/Button";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import {
  type ApprovalTextPart,
  approvalTextParts,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  approvalOptionLabel,
  defaultApprovalOptions,
  PUSH_HOOKS_APPROVAL_QUESTION,
  pushHooksApprovalRows,
} from "@t3tools/client-runtime/state/thread-requests";
import { T, useGT, useMessages, plural, part as gtPart } from "gt-react-native";
import { type ComponentRef, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { PendingApproval } from "@t3tools/client-runtime/work-log/thread-feed";
import { useEnvironmentScope } from "../../state/session";
import { CardText } from "../harness/CardText";
import { useMoreBelow } from "./useMoreBelow";

export interface PendingApprovalCardProps {
  readonly environmentId: EnvironmentId;
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  readonly respondingApprovalId: RuntimeRequestId | null;
  readonly onRespond: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

export function PendingApprovalCard(props: PendingApprovalCardProps) {
  const gt = useGT();
  const m = useMessages();
  const canRememberApproval = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const locale = useFormattingLocale();
  const options =
    props.approval.options ??
    // The main one on top.
    defaultApprovalOptions(m)
      .filter(({ decision }) => decision !== "cancel")
      .reverse();
  const warning = options.find((option) => option.warning)?.warning;
  const canRespond = props.approval.responseCapability === "live";
  const disabled = !canRespond || props.respondingApprovalId === props.approval.requestId;
  const [explanationOpen, setExplanationOpen] = useState(false);
  // Harness's own question reads as the app asking: a plain sentence, then what it names.
  const { pushHooks } = props.approval;
  const detail =
    !pushHooks && props.approval.detail ? approvalTextParts(props.approval.detail) : null;
  const { appName, requestKind } = props.approval;
  // A command that is shown says itself what it is.
  const title = pushHooks
    ? m(PUSH_HOOKS_APPROVAL_QUESTION)
    : (appName ?? (requestKind === "command" && detail ? null : requestKind));
  return (
    <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      {/* Nobody should have to approve a command that is out of sight. */}
      <CardText className="gap-2.5" shareOfScreen={0.4}>
        {title === null ? null : (
          <Text className="font-t3-bold text-lg text-foreground">{title}</Text>
        )}
        {pushHooks ? (
          <View className="gap-1.5">
            {pushHooksApprovalRows(pushHooks, m).map((row, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- rows never reorder and two hooks may read alike
              <View key={index} className="gap-0.5">
                <Text className="font-sans text-xs text-foreground-muted">{row.label}</Text>
                <Text selectable className="font-sans text-sm leading-normal text-foreground">
                  {row.name ? `${row.name}  ` : null}
                  <Text className="font-mono text-sm text-foreground">{row.code}</Text>
                </Text>
              </View>
            ))}
          </View>
        ) : detail ? (
          <>
            <ApprovalTextScroll parts={detail.parts} />
            {detail.hiddenLength > 0 ? (
              <>
                <Text className="font-sans text-xs leading-normal text-warning-foreground">
                  {gt`${plural(
                    { count: detail.hiddenLength },
                    {
                      one: gtPart`… ${{ hidden: detail.hiddenLength.toLocaleString(locale) }} character in the middle is not shown.`,
                      other: gtPart`… ${{ hidden: detail.hiddenLength.toLocaleString(locale) }} characters in the middle are not shown.`,
                    },
                  )} The text ends with:`}
                </Text>
                <ApprovalTextScroll parts={detail.tail} fromEnd />
              </>
            ) : null}
          </>
        ) : null}
        {props.approval.reason ? (
          <Text className="font-sans text-xs leading-normal text-warning-foreground">
            {ownerText(props.approval.reason)}
          </Text>
        ) : null}
        {props.approval.fullAccessOverride ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: explanationOpen }}
            onPress={() => setExplanationOpen((open) => !open)}
          >
            <Text className="font-t3-bold text-xs text-foreground-secondary underline">
              {m(FULL_ACCESS_OVERRIDE_QUESTION)}
            </Text>
            {explanationOpen ? (
              <Text className="mt-1 font-sans text-xs leading-normal text-foreground-muted">
                {fullAccessOverrideExplanation(props.approval.fullAccessOverride, m)}
              </Text>
            ) : null}
          </Pressable>
        ) : null}
        {!canRespond ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            <T>
              The provider process for this request is no longer available. Interrupt or restart the
              run to continue.
            </T>
          </Text>
        ) : null}
        {warning ? (
          <Text className="font-sans text-xs leading-normal text-warning-foreground">
            {warning}
          </Text>
        ) : null}
      </CardText>
      <View className="gap-2">
        {options
          .filter((option) => option.scope !== "project" || canRememberApproval)
          .map((option) => (
            <Button
              key={option.decision}
              answers={props.approval.requestId}
              label={approvalOptionLabel(option, m)}
              tone={
                option.decision === "accept"
                  ? "primary"
                  : option.decision === "decline"
                    ? "danger"
                    : "secondary"
              }
              disabled={disabled || !props.canOperateThread}
              onPress={() => void props.onRespond(props.approval.requestId, option.decision)}
              fullWidth
            />
          ))}
      </View>
      {!props.canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>This connection cannot respond to approvals.</T>
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Approval text in a height-capped box that scrolls on its own, so long prompts never push
 * the approval buttons off-screen. When `fromEnd` is set, the box opens on its last line.
 */
function ApprovalTextScroll(props: {
  readonly parts: ReadonlyArray<ApprovalTextPart>;
  readonly fromEnd?: boolean;
}) {
  const gt = useGT();
  const box = useRef<ComponentRef<typeof ScrollView>>(null);
  const { more, place } = useMoreBelow((y) => box.current?.scrollTo({ y }));
  return (
    <View className="gap-1.5">
      {more === null ? null : (
        <Pressable accessibilityRole="button" hitSlop={10} className="self-end" onPress={more}>
          <Text className="text-sm font-t3-medium text-primary-text">{gt`More below`}</Text>
        </Pressable>
      )}
      <ScrollView
        ref={box}
        className="max-h-40 grow-0"
        nestedScrollEnabled
        alwaysBounceVertical={false}
        scrollEventThrottle={16}
        onLayout={(event) => place({ height: event.nativeEvent.layout.height })}
        onScroll={(event) => place({ offset: event.nativeEvent.contentOffset.y })}
        onContentSizeChange={(_width, content) => {
          place({ content });
          if (props.fromEnd) box.current?.scrollToEnd({ animated: false });
        }}
      >
        <ApprovalTextParts parts={props.parts} />
      </ScrollView>
    </View>
  );
}

export function ApprovalTextParts(props: {
  readonly parts: ReadonlyArray<ApprovalTextPart>;
  readonly className?: string;
  readonly selectable?: boolean;
}) {
  return (
    <Text
      selectable={props.selectable}
      className={props.className ?? "font-sans text-sm leading-normal text-foreground-secondary"}
    >
      {props.parts.map((part, index) =>
        part.named ? (
          // Tinted only: a second font inside wrapped lines makes Android lay the text out shorter
          // than it draws, which cuts off its last lines.
          // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
          <Text key={index} className="text-warning-foreground">
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </Text>
  );
}
