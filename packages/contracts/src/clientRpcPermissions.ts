import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { CREDENTIALS_WS_METHODS } from "./credentialVault.ts";
import { HARNESS_ACCOUNT_WS_METHODS } from "./harnessAccounts.ts";
import { HARNESS_GATE_WS_METHODS } from "./harnessGate.ts";
import { HARNESS_PROJECT_WS_METHODS } from "./harnessProjects.ts";
import { HARNESS_TOOLS_WS_METHODS } from "./harnessTools.ts";
import { HARNESS_CHROME_WS_METHODS } from "./harnessChrome.ts";
import { HARNESS_PUSH_WS_METHODS } from "./harnessPush.ts";
import { HARNESS_ARCHIVE_WS_METHODS } from "./harnessArchive.ts";
import { HARNESS_LIVE_RPC_SCOPES } from "./harnessLive.ts";
import { HARNESS_TESTS_WS_METHODS } from "./harnessTests.ts";
import { HARNESS_UNIT_WS_METHODS } from "./harnessUnits.ts";
import { HARNESS_WAITING_WS_METHODS } from "./harnessWaiting.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { isMergeAction, PullRequestActionInput } from "./pullRequest.ts";
import { TICKET_WS_METHODS } from "./tickets.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverSetTelemetryTier]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
  // Harness owner writes: Invoyer posts and bookings, accounts, trust, folders, sealed tasks.
  [TICKET_WS_METHODS.ticketsPostComment]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsCreateTask]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsCreateSubtask]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsAddTimeEntry]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsSetStage]: AuthAccessWriteScope,
  // Merging may deploy production; only the owner's click sends it.
  [TICKET_WS_METHODS.ticketsMergePullRequest]: AuthAccessWriteScope,
  [HARNESS_TESTS_WS_METHODS.answer]: AuthAccessWriteScope,
  [HARNESS_TESTS_WS_METHODS.takeBack]: AuthAccessWriteScope,
  ...HARNESS_LIVE_RPC_SCOPES,
  [CREDENTIALS_WS_METHODS.credentialsLock]: AuthAccessWriteScope,
  [HARNESS_PROJECT_WS_METHODS.link]: AuthAccessWriteScope,
  [HARNESS_PROJECT_WS_METHODS.unlink]: AuthAccessWriteScope,
  [HARNESS_PROJECT_WS_METHODS.setRoot]: AuthAccessWriteScope,
  [HARNESS_PROJECT_WS_METHODS.addRepository]: AuthAccessWriteScope,
  // The answers reach the coordinator thread as the owner's own words.
  [HARNESS_UNIT_WS_METHODS.answerParked]: AuthAccessWriteScope,
  [HARNESS_WAITING_WS_METHODS.actOnCard]: AuthAccessWriteScope,
  [HARNESS_WAITING_WS_METHODS.approveSettings]: AuthAccessWriteScope,
  [HARNESS_WAITING_WS_METHODS.dismissNotice]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.add]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.remove]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.setIdentity]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.pin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.markSignedIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.addLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.startLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.completeLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.cancelLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.watchLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.confirmLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi]: AuthAccessWriteScope,
  [HARNESS_GATE_WS_METHODS.distrust]: AuthAccessWriteScope,
  [HARNESS_GATE_WS_METHODS.revokeSession]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.queueStart]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.scheduledApprove]: AuthAccessWriteScope,
  [HARNESS_PUSH_WS_METHODS.register]: AuthAccessWriteScope,
  [HARNESS_PUSH_WS_METHODS.unregister]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.scheduledRevoke]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.draftsApprove]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.draftsDiscard]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.runStart]: AuthAccessWriteScope,
  [HARNESS_TOOLS_WS_METHODS.runStop]: AuthAccessWriteScope,
  [HARNESS_CHROME_WS_METHODS.mirror]: AuthAccessWriteScope,
  [HARNESS_ARCHIVE_WS_METHODS.list]: AuthAccessReadScope,
  [HARNESS_TOOLS_WS_METHODS.sessionContinue]: AuthAccessWriteScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodePullRequestAction = Schema.decodeUnknownSync(PullRequestActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  // No Claude hook guards a linked computer or another client, so these ask for the owner's own
  // right: a merge, a push that can go to the default branch, which one for a pull request cannot,
  // and a commit, which runs the repository's hooks.
  if (method === WS_METHODS.pullRequestsRunAction && input !== undefined) {
    if (isMergeAction(decodePullRequestAction(input).action))
      return [AuthSourceControlWriteScope, AuthAccessWriteScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    const isOwners =
      payload.action === "push" ? payload.featureBranch !== true : payload.action !== "create_pr";
    const readsThread =
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr");
    return [
      AuthSourceControlWriteScope,
      ...(isOwners ? [AuthAccessWriteScope] : []),
      ...(readsThread ? [AuthOrchestrationReadScope] : []),
    ];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
