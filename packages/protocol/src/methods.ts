import * as z from 'zod/v4';
import { PermissionCancelParamsSchema } from './orchestrator.ts';
import { ClientInfoSchema } from './actor.ts';
import {
  AgentCloseParamsSchema,
  AgentCloseResultSchema,
  AgentPauseParamsSchema,
  AgentPauseResultSchema,
  AgentResumeParamsSchema,
  AgentResumeResultSchema,
  AgentLaterParamsSchema,
  AgentNextParamsSchema,
  AgentNextResultSchema,
  AgentLaterResultSchema,
  AgentCreateParamsSchema,
  AgentCreateResultSchema,
  AgentInjectParamsSchema,
  AgentInjectResultSchema,
  AgentContextParamsSchema,
  AgentContextResultSchema,
  AgentListParamsSchema,
  AgentListResultSchema,
  AgentModifyParamsSchema,
  AgentModifyResultSchema,
  AgentPromoteParamsSchema,
  AgentPromoteResultSchema,
  AgentReportParamsSchema,
  AgentReportResultSchema,
  AnswerResultSchema,
  DecideResultSchema,
  DiscussionListParamsSchema,
  DiscussionListResultSchema,
  DiscussionOpenParamsSchema,
  DiscussionOpenResultSchema,
  DiscussionSettleParamsSchema,
  DiscussionSettleResultSchema,
  FindingsDecideParamsSchema,
  FindingsListParamsSchema,
  FindingsListResultSchema,
  LaunchDismissParamsSchema,
  LaunchDismissResultSchema,
  LaunchPrepareParamsSchema,
  LaunchPrepareResultSchema,
  LaunchRequestParamsSchema,
  LaunchRequestResultSchema,
  LaunchSuggestParamsSchema,
  LaunchSuggestResultSchema,
  QuestionsAnswerParamsSchema,
  QuestionsListParamsSchema,
  QuestionsListResultSchema,
  RefAddParamsSchema,
  ReferenceResultSchema,
  RefListParamsSchema,
  RefListResultSchema,
  RefRemoveParamsSchema,
} from './agents.ts';
import {
  SpecAttachParamsSchema,
  SpecChangeResultSchema,
  SpecDetachParamsSchema,
  SpecForgetParamsSchema,
  SpecMoveParamsSchema,
  SpecListParamsSchema,
  SpecListResultSchema,
  SpecReadParamsSchema,
  SpecReadResultSchema,
  SpecReattachParamsSchema,
  SpecReattachResultSchema,
  SpecRestoreParamsSchema,
  SpecUndetachParamsSchema,
  SpecSummaryParamsSchema,
  SpecSummaryResultSchema,
} from './spec-index.ts';
import {
  ApplyCommitParamsSchema,
  ApplyCommitResultSchema,
  ApplyEnqueueParamsSchema,
  ApplyEnqueueResultSchema,
  ApplyResolveParamsSchema,
  ApplyResolveResultSchema,
  ApplyStatusParamsSchema,
  ApplyStatusResultSchema,
  ApplyUnapplyParamsSchema,
  ApplyUnapplyResultSchema,
} from './apply.ts';
import {
  DefinitionCheckParamsSchema,
  DefinitionCustomizeParamsSchema,
  DefinitionParamsSchema,
  DefinitionDeleteResultSchema,
  DefinitionSaveParamsSchema,
  DefinitionSaveResultSchema,
  DefinitionUndoParamsSchema,
  DefinitionUndoResultSchema,
  DefinitionsParamsSchema,
  KindsListResultSchema,
  PresetsListResultSchema,
  KindsCheckResultSchema,
  KindsShowResultSchema,
  PresetsCheckParamsSchema,
  PresetsCheckResultSchema,
  PresetsSaveParamsSchema,
  PresetsShowResultSchema,
  DefinitionRenameParamsSchema,
  OriginalChoiceParamsSchema,
} from './catalog.ts';
import {
  HarnessLoginParamsSchema,
  HarnessLoginStatusSchema,
  InstructionFileSchema,
  InstructionsDeleteParamsSchema,
  InstructionsListParamsSchema,
  InstructionsListResultSchema,
  InstructionsRenameParamsSchema,
  InstructionsSaveParamsSchema,
  InstructionsSaveResultSchema,
  InstructionsShowParamsSchema,
  InstructionsShowResultSchema,
  KeysRevealParamsSchema,
  KeysRevealResultSchema,
  KeysSetParamsSchema,
  KeysSetResultSchema,
  SettingsListParamsSchema,
  SettingsListResultSchema,
  SettingsResetParamsSchema,
  SettingsSetParamsSchema,
  SettingsUndoParamsSchema,
  SettingsWriteResultSchema,
} from './settings.ts';
import { type Draft, draft, type FinalMethod, finalMethod } from './registry.ts';
import {
  ChatCommandsParamsSchema,
  ChatCommandsResultSchema,
  ChatCompactParamsSchema,
  ChatCompactResultSchema,
  ChatEditParamsSchema,
  ChatEditResultSchema,
  ChatForceParamsSchema,
  ChatForceResultSchema,
  ChatMomentParamsSchema,
  ChatMomentResultSchema,
  ChatHistoryParamsSchema,
  ChatHistoryResultSchema,
  ChatInterruptParamsSchema,
  ChatInterruptResultSchema,
  ChatSendParamsSchema,
  ChatSendResultSchema,
  ChatWithdrawParamsSchema,
  ChatWithdrawResultSchema,
  ConfigShowParamsSchema,
  PendingListParamsSchema,
  PendingListResultSchema,
  PendingReplyParamsSchema,
  PendingReplyResultSchema,
  PlanSaveParamsSchema,
  PlanSaveResultSchema,
  PlanSetStepParamsSchema,
  PlanShowParamsSchema,
  PlanShowResultSchema,
  PlanStepChoicesParamsSchema,
  PlanStepChoicesResultSchema,
  PermissionResolveParamsSchema,
  QueueReorderParamsSchema,
  QueueReorderResultSchema,
  PermissionResolveResultSchema,
  SessionChoicesParamsSchema,
  SessionChoicesResultSchema,
  SessionCreateParamsSchema,
  SessionListParamsSchema,
  SessionListResultSchema,
  SessionRefParamsSchema,
  SessionArchiveParamsSchema,
  SessionDetachParamsSchema,
  SessionRenameParamsSchema,
  JobRenameParamsSchema,
  JobRenameResultSchema,
  CommandStartParamsSchema,
  CommandStartResultSchema,
  JobShowParamsSchema,
  JobShowResultSchema,
  JobStopParamsSchema,
  JobDoneParamsSchema,
  JobDoneResultSchema,
  JobStopResultSchema,
  JobStepParamsSchema,
  JobStepResultSchema,
  JobResumeParamsSchema,
  JobResumeResultSchema,
  FindParamsSchema,
  FindResultSchema,
  SessionResumeParamsSchema,
  StateSnapshotParamsSchema,
  StateSnapshotResultSchema,
  StateSubscribeParamsSchema,
  StateSubscribeResultSchema,
  WorkspaceListResultSchema,
} from './server.ts';
import { MachineUseResultSchema, RoomViewSchema } from './room.ts';
import {
  HarnessInfoSchema,
  MachineStateSchema,
  ResolvedConfigSchema,
  SessionSummarySchema,
} from './state.ts';

const count = z.number().int().nonnegative();

export const ServerInfoSchema = z.object({
  name: z.literal('rucher'),
  version: z.string().min(1),
});

export const InitializeParamsSchema = z.object({
  protocolVersion: z.number().int().positive(),
  client: ClientInfoSchema,
});

export const InitializeResultSchema = z.object({
  protocolVersion: z.number().int().positive(),
  server: ServerInfoSchema,
});

export const ServerStatusResultSchema = z.object({
  // Absent while the machine is calm, and on an older server.
  machine: MachineStateSchema.optional(),
  // Absent where no points are followed, and on an older server.
  room: RoomViewSchema.optional(),
  version: z.string().min(1),
  protocolVersion: z.number().int().positive(),
  pid: z.number().int().positive(),
  startedAt: z.iso.datetime(),
  socketPath: z.string().min(1),
  clients: count,
  runners: count,
  // The sessions the server holds.
  sessions: z.array(z.object({ id: z.string().min(1), name: z.string().nullable() })),
  logPath: z.string().min(1),
  // The data folder the server uses. Absent on an older server.
  data: z
    .object({
      folder: z.string().min(1),
      real: z.boolean(),
      copiedAt: z.iso.datetime().optional(),
      // A line saying the folder is not the real one; absent when it is.
      notice: z.string().min(1).optional(),
    })
    .optional(),
  // Never the tokens: each agent gets its own.
  mcp: z.object({ url: z.string().min(1) }).nullable(),
  // The binary the server's harness runs, and why it may not fit.
  harness: z
    .object({
      id: z.string().min(1),
      path: z.string().min(1),
      version: z.string().nullable(),
      minimum: z.string().nullable(),
      source: z.string().min(1),
      warning: z.string().nullable(),
    })
    .nullable(),
  compact: z.boolean().optional(),
  harnesses: z.array(HarnessInfoSchema),
});

export const ServerStopParamsSchema = z.object({
  force: z.boolean().optional(),
});

// Without `force`, the server keeps running while it holds sessions.
export const ServerStopResultSchema = z.object({
  stopping: z.boolean(),
  runners: count,
});

const empty = z.object({});
const sessionResult = z.object({ session: SessionSummarySchema });

export const METHODS = {
  initialize: finalMethod(InitializeParamsSchema, InitializeResultSchema),
  'server.status': finalMethod(empty, ServerStatusResultSchema),
  'server.stop': finalMethod(ServerStopParamsSchema, ServerStopResultSchema),
  'machine.use': finalMethod(empty, MachineUseResultSchema),

  'state.snapshot': finalMethod(StateSnapshotParamsSchema, StateSnapshotResultSchema),
  'state.subscribe': finalMethod(StateSubscribeParamsSchema, StateSubscribeResultSchema),

  'workspace.list': finalMethod(empty, WorkspaceListResultSchema),
  'session.list': finalMethod(SessionListParamsSchema, SessionListResultSchema),
  'session.choices': finalMethod(SessionChoicesParamsSchema, SessionChoicesResultSchema),
  'session.create': finalMethod(SessionCreateParamsSchema, sessionResult),
  'session.resume': finalMethod(SessionResumeParamsSchema, sessionResult),
  'session.close': finalMethod(SessionRefParamsSchema, sessionResult),
  // confirm: what it would interrupt; present, nothing was done.
  'session.detach': finalMethod(
    SessionDetachParamsSchema,
    sessionResult.extend({ confirm: z.string().optional() }),
  ),
  'session.archive': finalMethod(SessionArchiveParamsSchema, sessionResult),
  'session.rename': finalMethod(SessionRenameParamsSchema, sessionResult),
  'session.done': finalMethod(SessionRefParamsSchema, sessionResult),
  'session.hide': finalMethod(SessionRefParamsSchema, sessionResult),
  'session.pin': finalMethod(SessionRefParamsSchema, sessionResult),
  'session.unpin': finalMethod(SessionRefParamsSchema, sessionResult),
  'job.rename': finalMethod(JobRenameParamsSchema, JobRenameResultSchema),
  'job.show': finalMethod(JobShowParamsSchema, JobShowResultSchema),
  'job.stop': finalMethod(JobStopParamsSchema, JobStopResultSchema),
  'job.done': finalMethod(JobDoneParamsSchema, JobDoneResultSchema),
  'job.step': finalMethod(JobStepParamsSchema, JobStepResultSchema),
  'job.resume': finalMethod(JobResumeParamsSchema, JobResumeResultSchema),
  'permission.cancel': finalMethod(PermissionCancelParamsSchema, JobResumeResultSchema),
  // A heavy command that waits for room, started without.
  'command.start': finalMethod(CommandStartParamsSchema, CommandStartResultSchema),

  'launch.suggest': finalMethod(LaunchSuggestParamsSchema, LaunchSuggestResultSchema),
  'launch.request': finalMethod(LaunchRequestParamsSchema, LaunchRequestResultSchema),
  'launch.prepare': finalMethod(LaunchPrepareParamsSchema, LaunchPrepareResultSchema),
  'launch.dismiss': finalMethod(LaunchDismissParamsSchema, LaunchDismissResultSchema),
  'agent.create': finalMethod(AgentCreateParamsSchema, AgentCreateResultSchema),
  'agent.list': finalMethod(AgentListParamsSchema, AgentListResultSchema),
  'agent.context': finalMethod(AgentContextParamsSchema, AgentContextResultSchema),
  'agent.report': finalMethod(AgentReportParamsSchema, AgentReportResultSchema),
  'agent.promote': finalMethod(AgentPromoteParamsSchema, AgentPromoteResultSchema),
  'agent.inject': finalMethod(AgentInjectParamsSchema, AgentInjectResultSchema),
  'agent.modify': finalMethod(AgentModifyParamsSchema, AgentModifyResultSchema),
  'agent.close': finalMethod(AgentCloseParamsSchema, AgentCloseResultSchema),
  'agent.pause': finalMethod(AgentPauseParamsSchema, AgentPauseResultSchema),
  'agent.resume': finalMethod(AgentResumeParamsSchema, AgentResumeResultSchema),
  'agent.later': finalMethod(AgentLaterParamsSchema, AgentLaterResultSchema),
  'agent.next': finalMethod(AgentNextParamsSchema, AgentNextResultSchema),
  'queue.reorder': finalMethod(QueueReorderParamsSchema, QueueReorderResultSchema),

  // One method for every target, so @agent needs nothing new.
  'chat.send': finalMethod(ChatSendParamsSchema, ChatSendResultSchema),
  'chat.edit': finalMethod(ChatEditParamsSchema, ChatEditResultSchema),
  'chat.force': finalMethod(ChatForceParamsSchema, ChatForceResultSchema),
  'chat.moment': finalMethod(ChatMomentParamsSchema, ChatMomentResultSchema),
  'chat.withdraw': finalMethod(ChatWithdrawParamsSchema, ChatWithdrawResultSchema),
  'chat.interrupt': finalMethod(ChatInterruptParamsSchema, ChatInterruptResultSchema),
  'chat.compact': finalMethod(ChatCompactParamsSchema, ChatCompactResultSchema),
  'chat.history': finalMethod(ChatHistoryParamsSchema, ChatHistoryResultSchema),
  'chat.commands': finalMethod(ChatCommandsParamsSchema, ChatCommandsResultSchema),

  'questions.list': finalMethod(QuestionsListParamsSchema, QuestionsListResultSchema),
  'questions.answer': finalMethod(QuestionsAnswerParamsSchema, AnswerResultSchema),
  'findings.list': finalMethod(FindingsListParamsSchema, FindingsListResultSchema),
  'findings.decide': finalMethod(FindingsDecideParamsSchema, DecideResultSchema),
  // A thread per item under discussion, chatted with as the target `thread`. The agent proposes
  // through its own tool; the supervisor confirms through decide or answer.
  'discussion.open': finalMethod(DiscussionOpenParamsSchema, DiscussionOpenResultSchema),
  'discussion.list': finalMethod(DiscussionListParamsSchema, DiscussionListResultSchema),
  'discussion.settle': finalMethod(DiscussionSettleParamsSchema, DiscussionSettleResultSchema),

  'permission.resolve': finalMethod(PermissionResolveParamsSchema, PermissionResolveResultSchema),

  'pending.list': finalMethod(PendingListParamsSchema, PendingListResultSchema),
  'pending.reply': finalMethod(PendingReplyParamsSchema, PendingReplyResultSchema),

  'kinds.list': finalMethod(DefinitionsParamsSchema, KindsListResultSchema),
  'kinds.show': finalMethod(DefinitionParamsSchema, KindsShowResultSchema),
  'kinds.check': finalMethod(DefinitionCheckParamsSchema, KindsCheckResultSchema),
  'kinds.save': finalMethod(DefinitionSaveParamsSchema, DefinitionSaveResultSchema),
  'kinds.customize': finalMethod(DefinitionCustomizeParamsSchema, DefinitionSaveResultSchema),
  'kinds.delete': finalMethod(DefinitionParamsSchema, DefinitionDeleteResultSchema),
  'kinds.rename': finalMethod(DefinitionRenameParamsSchema, DefinitionSaveResultSchema),
  'kinds.original': finalMethod(OriginalChoiceParamsSchema, KindsShowResultSchema),
  'kinds.undo': finalMethod(DefinitionUndoParamsSchema, DefinitionUndoResultSchema),
  'presets.list': finalMethod(DefinitionsParamsSchema, PresetsListResultSchema),
  'presets.show': finalMethod(DefinitionParamsSchema, PresetsShowResultSchema),
  'presets.check': finalMethod(PresetsCheckParamsSchema, PresetsCheckResultSchema),
  'presets.save': finalMethod(PresetsSaveParamsSchema, DefinitionSaveResultSchema),
  'presets.customize': finalMethod(DefinitionCustomizeParamsSchema, DefinitionSaveResultSchema),
  'presets.delete': finalMethod(DefinitionParamsSchema, DefinitionDeleteResultSchema),
  'presets.rename': finalMethod(DefinitionRenameParamsSchema, DefinitionSaveResultSchema),
  'presets.original': finalMethod(OriginalChoiceParamsSchema, PresetsShowResultSchema),
  'presets.undo': finalMethod(DefinitionUndoParamsSchema, DefinitionUndoResultSchema),
  'profiles.list': draft('config (P2)'),
  'profiles.show': draft('config (P2)'),
  'profiles.check': draft('config (P2)'),

  'config.show': finalMethod(ConfigShowParamsSchema, ResolvedConfigSchema),
  'settings.list': finalMethod(SettingsListParamsSchema, SettingsListResultSchema),
  'settings.set': finalMethod(SettingsSetParamsSchema, SettingsWriteResultSchema),
  'settings.reset': finalMethod(SettingsResetParamsSchema, SettingsWriteResultSchema),
  'settings.undo': finalMethod(SettingsUndoParamsSchema, SettingsWriteResultSchema),
  'instructions.list': finalMethod(InstructionsListParamsSchema, InstructionsListResultSchema),
  'instructions.show': finalMethod(InstructionsShowParamsSchema, InstructionsShowResultSchema),
  'instructions.save': finalMethod(InstructionsSaveParamsSchema, InstructionsSaveResultSchema),
  'instructions.rename': finalMethod(InstructionsRenameParamsSchema, InstructionsSaveResultSchema),
  'instructions.delete': finalMethod(InstructionsDeleteParamsSchema, InstructionFileSchema),
  'harness.loginStatus': finalMethod(HarnessLoginParamsSchema, HarnessLoginStatusSchema),
  'harness.login': finalMethod(HarnessLoginParamsSchema, HarnessLoginStatusSchema),
  'harness.loginCancel': finalMethod(HarnessLoginParamsSchema, HarnessLoginStatusSchema),
  'keys.set': finalMethod(KeysSetParamsSchema, KeysSetResultSchema),
  'keys.reveal': finalMethod(KeysRevealParamsSchema, KeysRevealResultSchema),

  'ref.add': finalMethod(RefAddParamsSchema, ReferenceResultSchema),
  'ref.list': finalMethod(RefListParamsSchema, RefListResultSchema),
  'ref.remove': finalMethod(RefRemoveParamsSchema, ReferenceResultSchema),
  'spec.list': finalMethod(SpecListParamsSchema, SpecListResultSchema),
  'spec.read': finalMethod(SpecReadParamsSchema, SpecReadResultSchema),
  'spec.attach': finalMethod(SpecAttachParamsSchema, SpecChangeResultSchema),
  'spec.detach': finalMethod(SpecDetachParamsSchema, SpecChangeResultSchema),
  'spec.undetach': finalMethod(SpecUndetachParamsSchema, SpecChangeResultSchema),
  'spec.move': finalMethod(SpecMoveParamsSchema, SpecChangeResultSchema),
  'spec.summary': finalMethod(SpecSummaryParamsSchema, SpecSummaryResultSchema),
  'spec.reattach': finalMethod(SpecReattachParamsSchema, SpecReattachResultSchema),
  'spec.forget': finalMethod(SpecForgetParamsSchema, SpecChangeResultSchema),
  'spec.restore': finalMethod(SpecRestoreParamsSchema, SpecChangeResultSchema),
  'context.files': draft('context-files'),

  find: finalMethod(FindParamsSchema, FindResultSchema),

  'plan.show': finalMethod(PlanShowParamsSchema, PlanShowResultSchema),
  'plan.save': finalMethod(PlanSaveParamsSchema, PlanSaveResultSchema),
  'plan.stepChoices': finalMethod(PlanStepChoicesParamsSchema, PlanStepChoicesResultSchema),
  'plan.setStep': finalMethod(PlanSetStepParamsSchema, PlanSaveResultSchema),
  'plan.approve': draft('plans (A6)'),
  'waves.launch': draft('server step 6'),

  'apply.enqueue': finalMethod(ApplyEnqueueParamsSchema, ApplyEnqueueResultSchema),
  'apply.status': finalMethod(ApplyStatusParamsSchema, ApplyStatusResultSchema),
  'apply.unapply': finalMethod(ApplyUnapplyParamsSchema, ApplyUnapplyResultSchema),
  'apply.commit': finalMethod(ApplyCommitParamsSchema, ApplyCommitResultSchema),
  'apply.resolve': finalMethod(ApplyResolveParamsSchema, ApplyResolveResultSchema),

  'decisions.list': draft('decisions (B3)'),
  'decide.stats': draft('decisions (B3)'),

  'autonomy.set': draft('server step 10', ['level', 'profile', 'shadow']),
  'supervisor.status': draft('server step 10'),
  'supervisor.stop': draft('server step 10'),
  'pilot.takeOver': draft('server step 10'),

  'task.start': draft('server step 11', [
    'template',
    'workspace',
    'goal',
    'inputs',
    'origin',
    'dedupeKey',
  ]),
  'tasks.list': draft('server step 11'),
  'tasks.check': draft('server step 11'),
} as const satisfies Record<string, FinalMethod | Draft>;

export type Methods = typeof METHODS;
export type MethodName = keyof Methods;
export type FinalMethodName = {
  [M in MethodName]: Methods[M] extends FinalMethod ? M : never;
}[MethodName];

export type MethodParams<M extends MethodName> =
  Methods[M] extends FinalMethod<infer P> ? z.input<P> : unknown;

/** The params a handler gets: parsed, so a transformed field is in its output form. */
export type ParsedMethodParams<M extends MethodName> =
  Methods[M] extends FinalMethod<infer P> ? z.output<P> : unknown;

export type MethodResult<M extends MethodName> =
  Methods[M] extends FinalMethod<z.ZodType, infer R> ? z.output<R> : unknown;

export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(METHODS, name);
}
