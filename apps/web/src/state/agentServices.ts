import { createAgentServicesEnvironmentAtoms } from "@t3tools/client-runtime/state/agentServices";

import { connectionAtomRuntime } from "../connection/runtime";

export const agentServicesEnvironment = createAgentServicesEnvironmentAtoms(connectionAtomRuntime);
