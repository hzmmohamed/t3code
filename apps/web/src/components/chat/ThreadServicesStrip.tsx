import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgentService,
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { agentServiceAttention, OWNER_LEASE_PREFIX } from "@t3tools/shared/agentServices";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";

import {
  serviceDisplayName,
  threadServiceItems,
  useAgentServicesSnapshot,
  type ThreadServiceItem,
} from "../../agentServicesView";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { tickTextContent } from "../../lib/tickTextContent";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { agentServicesEnvironment } from "../../state/agentServices";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";

const VISIBLE_CHIPS = 2;
const STATE_DOT: Record<AgentService["state"], string> = {
  starting: "bg-info",
  ready: "bg-success",
  unhealthy: "bg-destructive",
  stopped: "bg-muted-foreground/40",
};

function formatUptime(startedAtMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - startedAtMs) / 60_000));
  if (minutes < 60) return `${minutes} m`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} m`;
}

function Sparkline(props: { readonly values: ReadonlyArray<number> }) {
  if (props.values.length < 2) return null;
  const max = Math.max(10, ...props.values);
  const points = props.values
    .map((value, index) => {
      const x = (index / (props.values.length - 1)) * 40;
      const y = 12 - (value / max) * 10;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg aria-hidden width="40" height="14" viewBox="0 0 40 14" className="shrink-0">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function reportFailure(title: string, result: unknown, m: MessageResolver) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(result, m) ?? String(result),
    }),
  );
}

/** Supporting servers a thread runs, apart from its background commands. Hidden while none run. */
export function ThreadServicesStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly guessedTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly threadSettled: boolean;
}) {
  const gt = useGT();
  const snapshot = useAgentServicesSnapshot(props.environmentId);
  const agentPorts = useThreadDiscoveredPorts(props).filter((port) => port.agent != null);
  const items = threadServiceItems({
    snapshot,
    threadId: props.threadId,
    guessedTasks: props.guessedTasks,
    agentPorts,
  });
  if (items.length === 0) return null;
  const shown = items.slice(0, VISIBLE_CHIPS);
  const hidden = items.slice(VISIBLE_CHIPS);
  return (
    <div
      role="group"
      aria-label={gt`Services`}
      className="flex min-w-0 shrink items-center gap-1.5"
      data-thread-services
    >
      {shown.map((item) => (
        <ServiceChip key={item.key} item={item} {...props} />
      ))}
      {hidden.length > 0 ? (
        <Popover>
          <PopoverTrigger render={<Button size="xs" variant="outline" />}>
            +{hidden.length}
          </PopoverTrigger>
          <PopoverPopup align="end" className="w-80">
            <div className="flex flex-col gap-1.5">
              {hidden.map((item) => (
                <ServiceChip key={item.key} item={item} {...props} />
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
}

function ServiceChip(props: {
  readonly item: ThreadServiceItem;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly threadSettled: boolean;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const { item } = props;
  const name = serviceDisplayName(item);
  const service = item.kind === "declared" ? item.service : null;
  const state =
    service?.state ?? (item.kind === "guessed" && item.ports.length > 0 ? "ready" : "starting");
  const attention =
    service === null
      ? null
      : agentServiceAttention(service, {
          nowMs: Date.parse(`${nowMinute}:00.000Z`),
          ownerSettled: props.threadSettled,
        });
  const ports =
    service?.ports ?? (item.kind === "guessed" ? item.ports.map((port) => port.port) : []);
  // The owner's own lease is not a user; jobs and other threads are.
  const users =
    service?.leases.filter(
      (lease) =>
        !(lease.id.startsWith(OWNER_LEASE_PREFIX) && lease.threadId === service.ownerThreadId),
    ).length ?? 0;
  const stateWord =
    state === "ready"
      ? gt({ context: "service state" })`ready`
      : state === "starting"
        ? item.kind === "guessed"
          ? gt({ context: "service state, no readiness probe" })`running`
          : gt({ context: "service state" })`starting`
        : state === "unhealthy"
          ? gt({ context: "service state" })`unhealthy`
          : gt({ context: "service state" })`stopped`;
  const startedAtMs = service !== null ? Date.parse(service.startedAt) : null;
  const readLogs = useAtomCommand(agentServicesEnvironment.logs, { reportFailure: false });
  const [logs, setLogs] = useState<ReadonlyArray<string> | null>(null);
  // Logs are read each time the panel opens, never streamed.
  const onOpenChange = async (open: boolean) => {
    if (!open || service === null) return;
    const result = await readLogs({
      environmentId: props.environmentId,
      input: { id: service.id, sinceSeconds: 300, limit: 8 },
    });
    setLogs(result._tag === "Success" ? result.value.lines : []);
  };
  return (
    <Popover onOpenChange={(open) => void onOpenChange(open)}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant={
              attention === "idle"
                ? "warning-outline"
                : attention === null
                  ? "outline"
                  : "destructive-outline"
            }
            className="min-w-0"
          />
        }
        aria-label={gt`Service ${{ name }}, ${{ state: stateWord }}`}
      >
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", STATE_DOT[state])} />
        <span className="truncate font-medium">{name}</span>
        <span className="hidden truncate text-muted-foreground sm:inline">
          {stateWord}
          {ports[0] === undefined ? null : ` · :${ports[0]}`}
          {users > 0 ? (
            <>
              {" · "}
              <T>
                <Var>{users}</Var> using
              </T>
            </>
          ) : null}
        </span>
        {item.kind === "guessed" ? (
          <Badge size="sm" variant="outline" className="hidden sm:inline-flex">
            <T context="a service inferred from a command">guessed</T>
          </Badge>
        ) : null}
        {service ? (
          <span className="hidden text-muted-foreground md:inline">
            <Sparkline values={service.cpu} />
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-[26rem] max-w-[calc(100vw-2rem)]">
        <ServicePanel
          item={item}
          name={name}
          stateWord={stateWord}
          state={state}
          ports={ports}
          startedAtMs={startedAtMs}
          logs={logs}
          environmentId={props.environmentId}
          projectId={props.projectId}
        />
      </PopoverPopup>
    </Popover>
  );
}

function ServicePanel(props: {
  readonly item: ThreadServiceItem;
  readonly name: string;
  readonly stateWord: string;
  readonly state: AgentService["state"];
  readonly ports: ReadonlyArray<number>;
  readonly startedAtMs: number | null;
  readonly logs: ReadonlyArray<string> | null;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}) {
  const gt = useGT();
  const { item, logs } = props;
  const m = useMessages();
  const service = item.kind === "declared" ? item.service : null;
  const canStop = useAtomValue(agentServicesEnvironment.stop.permissionAtom(props.environmentId));
  const stopService = useAtomCommand(agentServicesEnvironment.stop, { label: "service stop" });
  const setKeep = useAtomCommand(agentServicesEnvironment.setKeep, { label: "service keep" });
  const setCommandKind = useAtomCommand(agentServicesEnvironment.setCommandKind, {
    label: "service kind",
  });
  const stopLocalServer = useAtomCommand(previewEnvironment.stopLocalServer, {
    label: "service stop guessed",
  });
  const [busy, setBusy] = useState(false);

  const stop = async () => {
    setBusy(true);
    if (service !== null) {
      const result = await stopService({
        environmentId: props.environmentId,
        input: { id: service.id },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(
          gt`Could not stop ${{ name: props.name }}`,
          squashAtomCommandFailure(result),
          m,
        );
      }
    } else if (item.kind === "guessed") {
      for (const port of item.ports) {
        if (port.pid === null) continue;
        const result = await stopLocalServer({
          environmentId: props.environmentId,
          input: { pid: port.pid, port: port.port },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          reportFailure(
            gt`Could not stop ${{ name: props.name }}`,
            squashAtomCommandFailure(result),
            m,
          );
        }
      }
    }
    setBusy(false);
  };

  const notAService = async () => {
    if (item.kind !== "guessed" || props.projectId === null) return;
    await setCommandKind({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, signature: item.signature, kind: "job" },
    });
  };

  const url = service?.url ?? (item.kind === "guessed" && item.ports[0] ? item.ports[0].url : null);
  const stoppable =
    canStop &&
    (service !== null || (item.kind === "guessed" && item.ports.some((port) => port.pid !== null)));

  return (
    <div className="flex flex-col gap-2.5 text-sm">
      <div className="flex items-center gap-2">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATE_DOT[props.state])} />
        <span className="min-w-0 truncate font-semibold">{props.name}</span>
        <span className="min-w-0 truncate text-muted-foreground">
          {props.stateWord}
          {props.startedAtMs === null ? null : (
            <>
              {" · "}
              <span
                ref={tickTextContent(
                  (nowMs) => formatUptime(props.startedAtMs ?? nowMs, nowMs),
                  false,
                )}
              />
            </>
          )}
          {service?.cpu.at(-1) === undefined ? null : (
            <T>
              {" "}
              · CPU <Var>{service.cpu.at(-1)}</Var> %
            </T>
          )}
        </span>
        <span className="flex-1" />
        {stoppable ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void stop()}>
            {busy ? <T>Stopping...</T> : <T context="verb, stops a service">Stop</T>}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        {url ? (
          <a
            className="text-info-foreground hover:underline"
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            {url}
          </a>
        ) : null}
        {props.ports.slice(url ? 1 : 0).map((port) => (
          <span key={port}>:{port}</span>
        ))}
        {item.kind === "guessed" ? (
          <span>
            <T>Guessed from a background command; no readiness probe.</T>
          </span>
        ) : null}
      </div>
      <code className="block truncate rounded-md bg-code px-2 py-1 font-mono text-xs">
        {service?.command ?? (item.kind === "guessed" ? item.command : "")}
      </code>
      {service !== null && service.recentJobs.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            {gt`Used by · ${plural(
              { count: service.jobCount },
              {
                one: part`${{ count: service.jobCount }} job ran`,
                other: part`${{ count: service.jobCount }} jobs ran`,
              },
            )}`}
          </h3>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
            {service.recentJobs.slice(0, 3).map((job) => (
              <li key={job.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono">{job.command}</span>
                <span className="shrink-0 text-muted-foreground">
                  {job.endedAt === null ? (
                    <T context="job state">running</T>
                  ) : (
                    <T>
                      exit <Var>{job.exitCode ?? "?"}</Var>
                    </T>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {service !== null ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            <T>Logs · last 5 min</T>
          </h3>
          <pre className="m-0 max-h-40 overflow-auto rounded-md border bg-code p-2 font-mono text-2xs whitespace-pre-wrap">
            {logs === null ? "…" : logs.length === 0 ? gt`No log lines.` : logs.join("\n")}
          </pre>
        </section>
      ) : null}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {service?.source === "t3" ? (
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={service.keep}
              onChange={(event) =>
                void setKeep({
                  environmentId: props.environmentId,
                  input: { id: service.id, keep: event.currentTarget.checked },
                })
              }
            />
            <T>Keep running after this thread settles</T>
          </label>
        ) : null}
        {item.kind === "guessed" && props.projectId !== null ? (
          <Button size="xs" variant="ghost" onClick={() => void notAService()}>
            <T>Not a service</T>
          </Button>
        ) : null}
        <span className="flex-1" />
        {service !== null ? (
          <span>
            {service.keep ? (
              <T>
                Stops after <Var>{service.idleTimeoutMinutes}</Var> min unused.
              </T>
            ) : (
              <T>
                Stops when this thread settles, or <Var>{service.idleTimeoutMinutes}</Var> min
                unused.
              </T>
            )}
          </span>
        ) : null}
      </div>
    </div>
  );
}
