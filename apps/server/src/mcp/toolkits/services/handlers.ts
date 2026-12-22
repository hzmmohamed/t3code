import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentServices from "../../../agentServices/AgentServices.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import { ServicesToolkit } from "./tools.ts";

const callerThreadId = Effect.map(
  McpInvocationContext.McpInvocationContext,
  (context) => context.thread?.threadId ?? null,
);

/** The caller's checkout: its worktree, else its project's folder. */
const callerCwd = Effect.gen(function* () {
  const {
    projection: { thread },
  } = yield* readThread();
  if (thread.worktreePath) return thread.worktreePath;
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
  return Option.match(project, {
    onNone: () => null,
    onSome: (value) => value.workspaceRoot,
  });
});

const handlers = {
  service_up: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const services = yield* AgentServices.AgentServices;
      return yield* services.up({
        ...input,
        ownerThreadId: yield* callerThreadId,
        defaultCwd: input.cwd === undefined ? yield* callerCwd : null,
      });
    }),
  ),
  service_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const services = yield* AgentServices.AgentServices;
      const threadId = yield* callerThreadId;
      const nowMs = yield* Clock.currentTimeMillis;
      const { services: all } = yield* services.snapshot;
      const listed = input.name === undefined ? all : [yield* services.resolveName(input.name)];
      return {
        services: listed.map((service) => ({
          id: service.id,
          name: service.name,
          source: service.source,
          state: service.state,
          ownedByThisThread: threadId !== null && service.ownerThreadId === threadId,
          uptimeSeconds:
            service.state === "stopped"
              ? 0
              : Math.max(0, Math.round((nowMs - Date.parse(service.startedAt)) / 1_000)),
          url: service.url,
          ports: service.ports,
          leases: service.leases.length,
          jobCount: service.jobCount,
          cwd: service.cwd,
          command: service.command,
        })),
      };
    }),
  ),
  service_logs: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const services = yield* AgentServices.AgentServices;
      return yield* services.logs({
        id: input.name,
        ...(input.sinceSeconds === undefined ? {} : { sinceSeconds: input.sinceSeconds }),
        ...(input.grep === undefined ? {} : { grep: input.grep }),
      });
    }),
  ),
  service_down: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const services = yield* AgentServices.AgentServices;
      return { stopped: yield* services.down({ id: input.name }) };
    }),
  ),
  job_run: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const services = yield* AgentServices.AgentServices;
      return yield* services.runJob({
        ...input,
        threadId: yield* callerThreadId,
        defaultCwd: input.cwd === undefined ? yield* callerCwd : null,
      });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ServicesToolkit.tools>;

export const layer = McpToolAccess.toLayer(ServicesToolkit, handlers);
