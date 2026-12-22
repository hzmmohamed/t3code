import type {
  AgentService,
  AgentServicesSnapshot,
  DiscoveredLocalServer,
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  ThreadId,
} from "@t3tools/contracts";
import {
  commandKindOverridesFor,
  commandSignature,
  partitionBackgroundWork,
  type CommandKindOverrides,
} from "@t3tools/shared/agentServices";
import { AsyncResult } from "effect/reactivity";

import { appAtomRegistry } from "./rpc/atomRegistry";
import { agentServicesEnvironment } from "./state/agentServices";
import { useEnvironmentQueryData } from "./state/query";

export type ThreadServiceItem =
  | { readonly kind: "declared"; readonly key: string; readonly service: AgentService }
  | {
      readonly kind: "guessed";
      readonly key: string;
      readonly task: OrchestrationV2PendingBackgroundTask;
      readonly command: string;
      readonly signature: string;
      /** The thread's agent listeners, credited only when one guessed service could own them. */
      readonly ports: ReadonlyArray<DiscoveredLocalServer>;
    };

const EMPTY_OVERRIDES: CommandKindOverrides = new Map();

const snapshotAtom = (environmentId: EnvironmentId) =>
  agentServicesEnvironment.snapshot({ environmentId, input: {} });

export function useAgentServicesSnapshot(
  environmentId: EnvironmentId | null,
): AgentServicesSnapshot | null {
  return useEnvironmentQueryData(environmentId === null ? null : snapshotAtom(environmentId));
}

/** For handlers: whatever a mounted strip already received, without subscribing. */
export function readAgentServicesSnapshot(
  environmentId: EnvironmentId,
): AgentServicesSnapshot | null {
  const result = appAtomRegistry.get(snapshotAtom(environmentId));
  return AsyncResult.getOrElse(result, () => null);
}

export function commandKindOverrides(
  snapshot: AgentServicesSnapshot | null,
  projectId: string | null | undefined,
): CommandKindOverrides {
  return snapshot === null
    ? EMPTY_OVERRIDES
    : commandKindOverridesFor(snapshot.commandKindOverrides, projectId);
}

/** A thread's running services: the ones it started or uses, then its guessed servers. */
export function threadServiceItems(input: {
  readonly snapshot: AgentServicesSnapshot | null;
  readonly threadId: ThreadId;
  readonly guessedTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly agentPorts: ReadonlyArray<DiscoveredLocalServer>;
}): ReadonlyArray<ThreadServiceItem> {
  const declared = (input.snapshot?.services ?? []).filter(
    (service) =>
      service.state !== "stopped" &&
      (service.ownerThreadId === input.threadId ||
        service.leases.some((lease) => lease.threadId === input.threadId)),
  );
  const declaredPorts = new Set(declared.flatMap((service) => service.ports));
  const loosePorts = input.agentPorts.filter((port) => !declaredPorts.has(port.port));
  const guessed = input.guessedTasks.flatMap((task): ThreadServiceItem[] => {
    const command = task.command ?? task.description;
    if (command === undefined) return [];
    return [
      {
        kind: "guessed",
        key: `guessed:${task.taskId}`,
        task,
        command,
        signature: commandSignature(command),
        ports: input.guessedTasks.length === 1 ? loosePorts : [],
      },
    ];
  });
  return [
    ...declared.map((service): ThreadServiceItem => ({
      kind: "declared",
      key: service.id,
      service,
    })),
    ...guessed,
  ];
}

export function splitThreadBackgroundWork(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  overrides: CommandKindOverrides,
) {
  return partitionBackgroundWork(tasks, overrides);
}

export function serviceDisplayName(item: ThreadServiceItem): string {
  return item.kind === "declared" ? item.service.name : item.signature;
}
