import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/**
 * A supporting server an agent keeps running for other commands (a dev stack, a database), as
 * opposed to a job that computes a result and exits. Ready is a calm state, never "working".
 */
export const AgentServiceState = Schema.Literals(["starting", "ready", "unhealthy", "stopped"]);
export type AgentServiceState = typeof AgentServiceState.Type;

/** `t3`: started by the `service_up` tool; `agent-svc`: read from the agent-svc CLI's state. */
export const AgentServiceSource = Schema.Literals(["t3", "agent-svc"]);
export type AgentServiceSource = typeof AgentServiceSource.Type;

export const AgentServiceReadiness = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("http"), url: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("tcp"), port: PositiveInt }),
  Schema.Struct({ kind: Schema.Literal("log"), pattern: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("command"), command: TrimmedNonEmptyString }),
]);
export type AgentServiceReadiness = typeof AgentServiceReadiness.Type;

export const AgentServiceLease = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** What holds it: a job's command, or the owner thread while it is unsettled. */
  holder: TrimmedNonEmptyString,
  threadId: Schema.NullOr(ThreadId),
  since: IsoDateTime,
});
export type AgentServiceLease = typeof AgentServiceLease.Type;

export const AgentServiceJob = Schema.Struct({
  id: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  threadId: Schema.NullOr(ThreadId),
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  exitCode: Schema.NullOr(Schema.Int),
});
export type AgentServiceJob = typeof AgentServiceJob.Type;

export const AgentService = Schema.Struct({
  /** `<source>:<name>`, unique per environment. */
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  source: AgentServiceSource,
  state: AgentServiceState,
  command: TrimmedNonEmptyString,
  cwd: Schema.NullOr(TrimmedNonEmptyString),
  ownerThreadId: Schema.NullOr(ThreadId),
  readiness: Schema.NullOr(AgentServiceReadiness),
  startedAt: IsoDateTime,
  readyAt: Schema.NullOr(IsoDateTime),
  stoppedAt: Schema.NullOr(IsoDateTime),
  /** Since the probe started failing; attention starts 30 seconds later. */
  unhealthySince: Schema.NullOr(IsoDateTime),
  ports: Schema.Array(PositiveInt),
  url: Schema.NullOr(TrimmedNonEmptyString),
  leases: Schema.Array(AgentServiceLease),
  /** The latest jobs that ran against it, newest first. */
  recentJobs: Schema.Array(AgentServiceJob),
  jobCount: NonNegativeInt,
  /** When the last lease ended; null while leased. */
  idleSince: Schema.NullOr(IsoDateTime),
  idleTimeoutMinutes: PositiveInt,
  /** Survives its owner thread settling, until idle. */
  keep: Schema.Boolean,
  heavy: Schema.Boolean,
  /** CPU percent of one core over the last samples, oldest first. Empty until sampled. */
  cpu: Schema.Array(Schema.Number),
  lastError: Schema.NullOr(Schema.String),
});
export type AgentService = typeof AgentService.Type;

export const AgentBackgroundCommandKind = Schema.Literals(["service", "job"]);
export type AgentBackgroundCommandKind = typeof AgentBackgroundCommandKind.Type;

/** A user's correction of the server guess for a background command, by command signature. */
export const AgentCommandKindOverride = Schema.Struct({
  projectId: ProjectId,
  signature: TrimmedNonEmptyString,
  kind: AgentBackgroundCommandKind,
});
export type AgentCommandKindOverride = typeof AgentCommandKindOverride.Type;

export const AgentServicesSnapshot = Schema.Struct({
  services: Schema.Array(AgentService),
  commandKindOverrides: Schema.Array(AgentCommandKindOverride),
});
export type AgentServicesSnapshot = typeof AgentServicesSnapshot.Type;

export const AgentServiceTarget = Schema.Struct({ id: TrimmedNonEmptyString });
export type AgentServiceTarget = typeof AgentServiceTarget.Type;

export const AgentServiceSetKeepInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  keep: Schema.Boolean,
});
export type AgentServiceSetKeepInput = typeof AgentServiceSetKeepInput.Type;

export const AgentServiceLogsInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  sinceSeconds: Schema.optional(PositiveInt),
  grep: Schema.optional(TrimmedNonEmptyString),
  limit: Schema.optional(PositiveInt),
});
export type AgentServiceLogsInput = typeof AgentServiceLogsInput.Type;

export const AgentServiceLogs = Schema.Struct({
  lines: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
});
export type AgentServiceLogs = typeof AgentServiceLogs.Type;

export class AgentServiceError extends Schema.TaggedError<AgentServiceError>()(
  "AgentServiceError",
  {
    reason: Schema.Literals([
      "not-found",
      "not-ready",
      "ready-timeout",
      "exited",
      "heavy-cap",
      "spawn-failed",
      "unsupported",
      "conflict",
    ]),
    message: Schema.String,
    /** The last log lines, for a service that failed to come up. */
    logTail: Schema.optional(Schema.Array(Schema.String)),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

// MCP tools

export const AgentServiceUpInput = Schema.Struct({
  name: TrimmedNonEmptyString.annotate({
    description: "Short name, unique on this machine, such as `dev-stack`. Reused when it matches.",
  }),
  command: TrimmedNonEmptyString.annotate({ description: "Shell command that runs the server." }),
  cwd: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "Working directory. Defaults to this thread's workspace.",
  }),
  ready: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Readiness probe: an http(s) URL, `tcp:<port>`, `log:<regex>`, or `cmd:<command>` that exits 0. Without one, the first listening port counts.",
  }),
  timeoutSeconds: Schema.optional(PositiveInt).annotate({
    description: "How long to wait for ready. Default 120.",
  }),
  idleMinutes: Schema.optional(PositiveInt).annotate({
    description: "Stop after this long with no user once this thread settles. Default 30.",
  }),
  heavy: Schema.optional(Schema.Boolean).annotate({
    description:
      "A full stack (database, several servers). At most 3 heavy services run per machine.",
  }),
});
export type AgentServiceUpInput = typeof AgentServiceUpInput.Type;

export const AgentServiceUpResult = Schema.Struct({
  id: TrimmedNonEmptyString,
  state: AgentServiceState,
  reused: Schema.Boolean,
  url: Schema.NullOr(TrimmedNonEmptyString),
  ports: Schema.Array(PositiveInt),
});
export type AgentServiceUpResult = typeof AgentServiceUpResult.Type;

export const AgentServiceStatusInput = Schema.Struct({
  name: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "One service. Omit for every service on this machine.",
  }),
});
export type AgentServiceStatusInput = typeof AgentServiceStatusInput.Type;

export const AgentServiceStatusEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  source: AgentServiceSource,
  state: AgentServiceState,
  ownedByThisThread: Schema.Boolean,
  uptimeSeconds: NonNegativeInt,
  url: Schema.NullOr(TrimmedNonEmptyString),
  ports: Schema.Array(PositiveInt),
  leases: NonNegativeInt,
  jobCount: NonNegativeInt,
  cwd: Schema.NullOr(TrimmedNonEmptyString),
  command: TrimmedNonEmptyString,
});
export type AgentServiceStatusEntry = typeof AgentServiceStatusEntry.Type;

export const AgentServiceStatusResult = Schema.Struct({
  services: Schema.Array(AgentServiceStatusEntry),
});
export type AgentServiceStatusResult = typeof AgentServiceStatusResult.Type;

export const AgentServiceLogsToolInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  sinceSeconds: Schema.optional(PositiveInt).annotate({ description: "Default 300." }),
  grep: Schema.optional(TrimmedNonEmptyString).annotate({ description: "Regex lines must match." }),
});
export type AgentServiceLogsToolInput = typeof AgentServiceLogsToolInput.Type;

export const AgentServiceDownInput = Schema.Struct({ name: TrimmedNonEmptyString });
export type AgentServiceDownInput = typeof AgentServiceDownInput.Type;

export const AgentServiceDownResult = Schema.Struct({ stopped: Schema.Boolean });
export type AgentServiceDownResult = typeof AgentServiceDownResult.Type;

export const AgentJobRunInput = Schema.Struct({
  command: TrimmedNonEmptyString.annotate({ description: "Shell command; runs to completion." }),
  uses: Schema.optional(Schema.Array(TrimmedNonEmptyString)).annotate({
    description:
      "Service names this job needs. Each must be ready; each holds a lease while the job runs.",
  }),
  cwd: Schema.optional(TrimmedNonEmptyString),
  timeoutSeconds: Schema.optional(PositiveInt).annotate({ description: "Default 600." }),
});
export type AgentJobRunInput = typeof AgentJobRunInput.Type;

export const AgentJobRunResult = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Int),
  timedOut: Schema.Boolean,
  durationMs: NonNegativeInt,
  /** The output's tail, stdout and stderr interleaved. */
  output: Schema.String,
  truncated: Schema.Boolean,
});
export type AgentJobRunResult = typeof AgentJobRunResult.Type;
