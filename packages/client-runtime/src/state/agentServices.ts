import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Supporting servers agents keep running, per environment, and the commands that act on them. */
export function createAgentServicesEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    snapshot: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:agent-services:snapshot",
      tag: WS_METHODS.subscribeAgentServices,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-services:stop",
      tag: WS_METHODS.agentServicesStop,
    }),
    setKeep: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-services:set-keep",
      tag: WS_METHODS.agentServicesSetKeep,
    }),
    logs: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-services:logs",
      tag: WS_METHODS.agentServicesLogs,
    }),
    setCommandKind: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-services:set-command-kind",
      tag: WS_METHODS.agentServicesSetCommandKind,
    }),
  };
}
