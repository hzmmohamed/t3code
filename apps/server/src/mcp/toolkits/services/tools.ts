import {
  AgentJobRunInput,
  AgentJobRunResult,
  AgentServiceDownInput,
  AgentServiceDownResult,
  AgentServiceError,
  AgentServiceLogs,
  AgentServiceLogsToolInput,
  AgentServiceStatusInput,
  AgentServiceStatusResult,
  AgentServiceUpInput,
  AgentServiceUpResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as AgentServices from "../../../agentServices/AgentServices.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectService.ProjectService,
  AgentServices.AgentServices,
];
const failure = Schema.Union([AgentServiceError, OrchestratorMcpFailure]);

const ServiceUpTool = Tool.make("service_up", {
  description:
    "Start a supporting server other commands run against (dev stack, database, preview server) and return once it is ready, with its URL and ports. Use this instead of a background shell command for servers. Reuses a running service with the same name, command and folder. It stops when this thread settles, unless the user keeps it. Never sleep or poll logs for readiness; pass `ready`.",
  parameters: AgentServiceUpInput,
  success: AgentServiceUpResult,
  failure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Start a service")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ServiceStatusTool = Tool.make("service_status", {
  description:
    "List services on this machine: state (starting, ready, unhealthy, stopped), uptime, URL, ports, how many jobs use each. Check before `service_up` to reuse a running stack.",
  parameters: AgentServiceStatusInput,
  success: AgentServiceStatusResult,
  failure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List services")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ServiceLogsTool = Tool.make("service_logs", {
  description:
    "Read a service's recent log lines (default: last 5 minutes, at most 200 lines). Filter with `grep` rather than reading everything.",
  parameters: AgentServiceLogsToolInput,
  success: AgentServiceLogs,
  failure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read service logs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ServiceDownTool = Tool.make("service_down", {
  description:
    "Stop a service and every process it started. Only stop services you started, or ones the user asked you to stop.",
  parameters: AgentServiceDownInput,
  success: AgentServiceDownResult,
  failure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Stop a service")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const JobRunTool = Tool.make("job_run", {
  description:
    "Run a finite command to completion against services in `uses` (each must be ready; fails fast otherwise) and return its exit code and output tail. The job shows under each service it used. For commands that need no service, use your shell.",
  parameters: AgentJobRunInput,
  success: AgentJobRunResult,
  failure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Run a job against services")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ServicesToolkit = Toolkit.make(
  ServiceUpTool,
  ServiceStatusTool,
  ServiceLogsTool,
  ServiceDownTool,
  JobRunTool,
);
