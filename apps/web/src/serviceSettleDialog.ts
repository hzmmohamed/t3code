export interface ServiceSettleRow {
  readonly id: string;
  readonly name: string;
  readonly users: number;
  readonly keep: boolean;
}

export type ServiceSettleChoice = "stop" | "keep";

export type ServiceSettleDialogState =
  | { readonly status: "idle" }
  | {
      readonly status: "open";
      readonly threadTitle: string | null;
      readonly rows: ReadonlyArray<ServiceSettleRow>;
    };

const idle: ServiceSettleDialogState = { status: "idle" };
let state: ServiceSettleDialogState = idle;
let pending: ((choices: ReadonlyMap<string, ServiceSettleChoice> | null) => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: ServiceSettleDialogState) {
  state = next;
  for (const listener of listeners) listener();
}

export function readServiceSettleDialogState(): ServiceSettleDialogState {
  return state;
}

export function subscribeServiceSettleDialogHost(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    respondToServiceSettleDialog(null);
  };
}

/**
 * Asks what to do with a settling thread's running services. Null means cancel; undefined means
 * no host is mounted, and the caller settles without asking.
 */
export function requestServiceSettle(input: {
  readonly threadTitle: string | null;
  readonly rows: ReadonlyArray<ServiceSettleRow>;
}): Promise<ReadonlyMap<string, ServiceSettleChoice> | null> | undefined {
  if (listeners.size === 0 || pending !== null) return undefined;
  return new Promise((resolve) => {
    pending = resolve;
    publish({ status: "open", threadTitle: input.threadTitle, rows: input.rows });
  });
}

export function respondToServiceSettleDialog(
  choices: ReadonlyMap<string, ServiceSettleChoice> | null,
): void {
  const resolve = pending;
  pending = null;
  publish(idle);
  resolve?.(choices);
}
