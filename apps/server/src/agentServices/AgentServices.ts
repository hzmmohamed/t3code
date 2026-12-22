import {
  AgentServiceError,
  type AgentCommandKindOverride,
  type AgentJobRunInput,
  type AgentJobRunResult,
  type AgentService,
  type AgentServiceJob,
  type AgentServiceLogs,
  type AgentServiceLogsInput,
  type AgentServiceReadiness,
  type AgentServicesSnapshot,
  type AgentServiceUpInput,
  type AgentServiceUpResult,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_HEAVY_SERVICE_CAP,
  DEFAULT_SERVICE_IDLE_MINUTES,
  heavyCapHolders,
  isIdleExpired,
  nextIdleSince,
  ownerLeaseId,
  releaseOwnerLease,
} from "@t3tools/shared/agentServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as NodeNet from "node:net";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";

const LOG_LINES_KEPT = 5_000;
const RECENT_JOBS_KEPT = 10;
const CPU_SAMPLES_KEPT = 20;
const TICK = Duration.seconds(10);
const PROBE_BACKOFF = Duration.millis(250);
const DEFAULT_READY_TIMEOUT_SECONDS = 120;
const DEFAULT_JOB_TIMEOUT_SECONDS = 600;
const JOB_OUTPUT_BYTES = 64 * 1024;
const LOG_TAIL_ON_FAILURE = 40;
const AGENT_SVC_DIR = "agent-svc";
const OVERRIDES_FILE = "agent-services.json";

/** One file per service under `$XDG_RUNTIME_DIR/agent-svc/`, written by the agent-svc CLI. */
const AgentSvcStateFile = Schema.Struct({
  version: Schema.Literal(1),
  name: Schema.String,
  command: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  cwd: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.Literals(["starting", "ready", "unhealthy", "stopped"]),
  owner: Schema.optional(
    Schema.Struct({
      session: Schema.optional(Schema.NullOr(Schema.String)),
      thread: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  startedAt: Schema.String,
  readyAt: Schema.optional(Schema.NullOr(Schema.String)),
  stoppedAt: Schema.optional(Schema.NullOr(Schema.String)),
  unhealthySince: Schema.optional(Schema.NullOr(Schema.String)),
  ports: Schema.optional(Schema.Array(Schema.Int)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  leases: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        holder: Schema.String,
        thread: Schema.optional(Schema.NullOr(Schema.String)),
        since: Schema.String,
      }),
    ),
  ),
  jobCount: Schema.optional(Schema.Int),
  idleSince: Schema.optional(Schema.NullOr(Schema.String)),
  idleSeconds: Schema.optional(Schema.Int),
  heavy: Schema.optional(Schema.Boolean),
  cpuPercent: Schema.optional(Schema.NullOr(Schema.Number)),
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeAgentSvcState = Schema.decodeUnknownOption(Schema.fromJsonString(AgentSvcStateFile));

const OverridesFile = Schema.Struct({
  commandKindOverrides: Schema.Array(
    Schema.Struct({
      projectId: Schema.String,
      signature: Schema.String,
      kind: Schema.Literals(["service", "job"]),
    }),
  ),
});
const decodeOverrides = Schema.decodeUnknownOption(Schema.fromJsonString(OverridesFile));
const encodeOverrides = Schema.encodeEffect(Schema.fromJsonString(OverridesFile));

export class AgentServices extends Context.Service<
  AgentServices,
  {
    readonly snapshot: Effect.Effect<AgentServicesSnapshot>;
    readonly changes: Stream.Stream<AgentServicesSnapshot>;
    /** Starts the service, or returns the running one with the same name, cwd and command. */
    readonly up: (
      input: AgentServiceUpInput & {
        readonly ownerThreadId: ThreadId | null;
        readonly defaultCwd: string | null;
      },
    ) => Effect.Effect<AgentServiceUpResult, AgentServiceError>;
    readonly down: (input: { readonly id: string }) => Effect.Effect<boolean, AgentServiceError>;
    readonly logs: (
      input: AgentServiceLogsInput,
    ) => Effect.Effect<AgentServiceLogs, AgentServiceError>;
    readonly setKeep: (input: {
      readonly id: string;
      readonly keep: boolean;
    }) => Effect.Effect<void, AgentServiceError>;
    readonly setCommandKind: (override: AgentCommandKindOverride) => Effect.Effect<void>;
    /** Runs a finite command with a lease on each service it uses. */
    readonly runJob: (
      input: AgentJobRunInput & {
        readonly threadId: ThreadId | null;
        readonly defaultCwd: string | null;
      },
    ) => Effect.Effect<AgentJobRunResult, AgentServiceError>;
    /** The thread settled, was archived or deleted: its scope ended. */
    readonly releaseThread: (threadId: ThreadId) => Effect.Effect<void>;
    /** Resolves a name the agent gave to a service id. */
    readonly resolveName: (name: string) => Effect.Effect<AgentService, AgentServiceError>;
  }
>()("t3/agentServices/AgentServices") {}

interface LogLine {
  readonly at: number;
  readonly text: string;
}

interface OwnedService {
  service: AgentService;
  readonly logs: LogLine[];
  readonly scope: Scope.Closeable;
  readonly pid: number | null;
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

function safeRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, "u");
  } catch {
    return null;
  }
}

function parseReadiness(ready: string | undefined): AgentServiceReadiness | null {
  if (ready === undefined) return null;
  if (/^https?:\/\//u.test(ready)) return { kind: "http", url: ready };
  const [prefix, ...rest] = ready.split(":");
  const value = rest.join(":").trim();
  if (prefix === "tcp" && /^\d+$/u.test(value)) return { kind: "tcp", port: Number(value) };
  if (prefix === "log" && value.length > 0) return { kind: "log", pattern: value };
  if (prefix === "cmd" && value.length > 0) return { kind: "command", command: value };
  return null;
}

function portsOf(readiness: AgentServiceReadiness | null): number[] {
  if (readiness?.kind === "tcp") return [readiness.port];
  if (readiness?.kind === "http") {
    const url = new URL(readiness.url);
    return url.port === "" ? [] : [Number(url.port)];
  }
  return [];
}

const tcpOpen = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    const done = (open: boolean) => {
      socket.destroy();
      resume(Effect.succeed(open));
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    return Effect.sync(() => socket.destroy());
  });

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const serviceScope = yield* Effect.scope;
  const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const httpAnswers = (url: string) =>
    httpClient.get(url).pipe(
      Effect.map((response) => response.status < 500),
      Effect.scoped,
      Effect.timeoutOption(Duration.seconds(2)),
      Effect.map((answered) => Option.getOrElse(answered, () => false)),
      Effect.orElseSucceed(() => false),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    );

  const runtimeDir = environment.XDG_RUNTIME_DIR?.trim();
  const agentSvcDir = runtimeDir ? path.join(runtimeDir, AGENT_SVC_DIR) : null;
  const overridesPath = path.join(config.stateDir, OVERRIDES_FILE);

  const owned = new Map<string, OwnedService>();
  let jobCounter = 0;
  let agentSvcServices: AgentService[] = [];
  let overrides: AgentCommandKindOverride[] = yield* fileSystem.readFileString(overridesPath).pipe(
    Effect.map((text) =>
      Option.match(decodeOverrides(text), {
        onNone: () => [],
        onSome: (file) => file.commandKindOverrides as AgentCommandKindOverride[],
      }),
    ),
    Effect.orElseSucceed(() => []),
  );

  const buildSnapshot = (): AgentServicesSnapshot => ({
    services: [...[...owned.values()].map((entry) => entry.service), ...agentSvcServices],
    commandKindOverrides: overrides,
  });
  const ref = yield* SubscriptionRef.make(buildSnapshot());
  const publish = Effect.suspend(() => SubscriptionRef.set(ref, buildSnapshot()));

  const update = (id: string, change: (service: AgentService, now: string) => AgentService) =>
    Effect.flatMap(nowIso, (now) => {
      const entry = owned.get(id);
      if (entry === undefined) return Effect.void;
      entry.service = change(entry.service, now);
      return publish;
    });

  const allServices = () => buildSnapshot().services;

  const notFound = (name: string) =>
    new AgentServiceError({ reason: "not-found", message: `No service named ${name} is running.` });

  const resolveName = (name: string) =>
    Effect.suspend(() => {
      const services = allServices().filter(
        (service) => service.name === name || service.id === name,
      );
      const running = services.find((service) => service.state !== "stopped");
      const found = running ?? services[0];
      return found === undefined ? Effect.fail(notFound(name)) : Effect.succeed(found);
    });

  const appendLog = (entry: OwnedService, text: string, at: number) => {
    entry.logs.push({ at, text });
    if (entry.logs.length > LOG_LINES_KEPT)
      entry.logs.splice(0, entry.logs.length - LOG_LINES_KEPT);
  };

  const tail = (entry: OwnedService) =>
    entry.logs.slice(-LOG_TAIL_ON_FAILURE).map((line) => line.text);

  /** Listening TCP ports of a process group, from `ss` on Linux. */
  const listeningPorts = (pgid: number) =>
    platform !== "linux"
      ? Effect.succeed<number[]>([])
      : Effect.gen(function* () {
          const output = yield* runner
            .run({ command: "ss", args: ["-H", "-ltnp"], timeout: Duration.seconds(5) })
            .pipe(Effect.orElseSucceed(() => null));
          if (output === null) return [];
          const ports = new Set<number>();
          for (const line of output.stdout.split("\n")) {
            const port = /:(\d+)\s/u.exec(line.split(/\s+/u).slice(3, 4).join(" ") + " ")?.[1];
            const pids = [...line.matchAll(/pid=(\d+)/gu)].map((match) => Number(match[1]));
            if (port === undefined || pids.length === 0) continue;
            for (const pid of pids) {
              const group = yield* processGroupOf(pid);
              if (group === pgid) ports.add(Number(port));
            }
          }
          return [...ports].toSorted((a, b) => a - b);
        });

  const processGroupOf = (pid: number) =>
    fileSystem.readFileString(`/proc/${pid}/stat`).pipe(
      Effect.map((stat) => Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2])),
      Effect.orElseSucceed(() => null),
    );

  /** CPU ticks of every process in a group, Linux only. */
  const groupCpuTicks = (pgid: number) =>
    platform !== "linux"
      ? Effect.succeed<number | null>(null)
      : Effect.gen(function* () {
          const entries = yield* fileSystem
            .readDirectory("/proc")
            .pipe(Effect.orElseSucceed(() => []));
          let ticks = 0;
          for (const name of entries) {
            if (!/^\d+$/u.test(name)) continue;
            const stat = yield* fileSystem
              .readFileString(`/proc/${name}/stat`)
              .pipe(Effect.orElseSucceed(() => null));
            if (stat === null) continue;
            const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
            if (Number(fields[2]) !== pgid) continue;
            ticks += Number(fields[11]) + Number(fields[12]);
          }
          return ticks;
        });

  const probeOnce = (entry: OwnedService): Effect.Effect<boolean> => {
    const readiness = entry.service.readiness;
    switch (readiness?.kind) {
      case "http":
        return httpAnswers(readiness.url);
      case "tcp":
        return tcpOpen(readiness.port);
      case "command":
        return runner
          .run({
            command: "/bin/sh",
            args: ["-c", readiness.command],
            cwd: entry.service.cwd ?? undefined,
            timeout: Duration.seconds(10),
          })
          .pipe(
            Effect.map((output) => output.code === 0),
            Effect.orElseSucceed(() => false),
          );
      case "log":
        return Effect.succeed(entry.service.state === "ready");
      case undefined:
        return entry.pid === null
          ? Effect.succeed(false)
          : listeningPorts(entry.pid).pipe(Effect.map((ports) => ports.length > 0));
    }
  };

  const markReady = Effect.fn("AgentServices.markReady")(function* (id: string) {
    const entry = owned.get(id);
    if (entry === undefined) return;
    const ports = entry.pid === null ? [] : yield* listeningPorts(entry.pid);
    yield* update(id, (service, now) => ({
      ...service,
      state: "ready",
      readyAt: service.readyAt ?? now,
      unhealthySince: null,
      ports: ports.length > 0 ? ports : service.ports,
      url: service.url ?? (ports[0] === undefined ? null : `http://127.0.0.1:${ports[0]}/`),
    }));
  });

  const stopEntry = Effect.fn("AgentServices.stopEntry")(function* (
    id: string,
    reason: string | null,
  ) {
    const entry = owned.get(id);
    if (entry === undefined || entry.service.state === "stopped") return false;
    yield* update(id, (service, now) => ({
      ...service,
      state: "stopped",
      stoppedAt: now,
      leases: [],
      lastError: reason ?? service.lastError,
    }));
    yield* Scope.close(entry.scope, Exit.void);
    return true;
  });

  const up: AgentServices["Service"]["up"] = Effect.fn("AgentServices.up")(function* (input) {
    const cwd = input.cwd ?? input.defaultCwd;
    const existing = allServices().find(
      (service) => service.name === input.name && service.state !== "stopped",
    );
    if (existing !== undefined) {
      if (existing.command !== input.command || (cwd !== null && existing.cwd !== cwd)) {
        return yield* new AgentServiceError({
          reason: "conflict",
          message: `${input.name} is already running another command or folder. Use another name, or service_down it first.`,
        });
      }
      if (existing.source === "t3" && input.ownerThreadId !== null) {
        yield* addLease(
          existing.id,
          ownerLeaseId(input.ownerThreadId),
          "thread",
          input.ownerThreadId,
        );
      }
      return {
        id: existing.id,
        state: existing.state,
        reused: true,
        url: existing.url,
        ports: existing.ports,
      };
    }
    if (input.heavy === true) {
      const holders = heavyCapHolders(allServices(), DEFAULT_HEAVY_SERVICE_CAP);
      if (holders !== null) {
        return yield* new AgentServiceError({
          reason: "heavy-cap",
          message: `${DEFAULT_HEAVY_SERVICE_CAP} heavy services already run on this machine: ${holders.join(", ")}. Reuse or stop one first.`,
        });
      }
    }
    const readiness = parseReadiness(input.ready);
    if (input.ready !== undefined && readiness === null) {
      return yield* new AgentServiceError({
        reason: "not-ready",
        message: "ready must be an http(s) URL, tcp:<port>, log:<regex> or cmd:<command>.",
      });
    }
    const id = `t3:${input.name}`;
    const startedAt = yield* nowIso;
    const scope = yield* Scope.fork(serviceScope);
    const handle = yield* spawner
      .spawn(
        ChildProcess.make("/bin/sh", ["-c", input.command], {
          ...(cwd === null ? {} : { cwd }),
          detached: true,
          forceKillAfter: Duration.seconds(5),
          ...(input.ownerThreadId === null
            ? {}
            : { env: { T3CODE_THREAD_ID: input.ownerThreadId }, extendEnv: true }),
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.mapError(
          (cause) =>
            new AgentServiceError({
              reason: "spawn-failed",
              message: `${input.name} did not start.`,
              cause,
            }),
        ),
      );
    const entry: OwnedService = {
      service: {
        id,
        name: input.name,
        source: "t3",
        state: "starting",
        command: input.command,
        cwd,
        ownerThreadId: input.ownerThreadId,
        readiness,
        startedAt,
        readyAt: null,
        stoppedAt: null,
        unhealthySince: null,
        ports: portsOf(readiness),
        url: readiness?.kind === "http" ? readiness.url : null,
        leases:
          input.ownerThreadId === null
            ? []
            : [
                {
                  id: ownerLeaseId(input.ownerThreadId),
                  holder: "thread",
                  threadId: input.ownerThreadId,
                  since: startedAt,
                },
              ],
        recentJobs: [],
        jobCount: 0,
        idleSince: input.ownerThreadId === null ? startedAt : null,
        idleTimeoutMinutes: input.idleMinutes ?? DEFAULT_SERVICE_IDLE_MINUTES,
        keep: false,
        heavy: input.heavy === true,
        cpu: [],
        lastError: null,
      },
      logs: [],
      scope,
      pid: Number(handle.pid),
    };
    owned.set(id, entry);
    yield* publish;

    const logMatched = yield* Deferred.make<void>();
    const logPattern = readiness?.kind === "log" ? new RegExp(readiness.pattern, "u") : null;
    let partial = "";
    yield* handle.all.pipe(
      Stream.decodeText,
      Stream.runForEach((chunk) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) => {
          const lines = (partial + chunk).split("\n");
          partial = lines.pop() ?? "";
          let matched = false;
          for (const line of lines) {
            appendLog(entry, line, at);
            if (logPattern?.test(line) === true) matched = true;
          }
          return matched ? Deferred.succeed(logMatched, undefined) : Effect.void;
        }),
      ),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    const exited = yield* Deferred.make<number | null>();
    yield* handle.exitCode.pipe(
      Effect.map(Number),
      Effect.orElseSucceed(() => null),
      Effect.flatMap((code) =>
        Deferred.succeed(exited, code).pipe(
          Effect.andThen(
            update(id, (service, now) =>
              service.state === "stopped"
                ? service
                : {
                    ...service,
                    state: "stopped",
                    stoppedAt: now,
                    leases: [],
                    lastError: `Exited with code ${code ?? "unknown"}.`,
                  },
            ),
          ),
        ),
      ),
      Effect.forkIn(serviceScope),
    );

    const waitReady =
      logPattern !== null
        ? Deferred.await(logMatched)
        : probeOnce(entry).pipe(
            Effect.repeat({ schedule: Schedule.spaced(PROBE_BACKOFF), until: (ready) => ready }),
          );
    const timeout = Duration.seconds(input.timeoutSeconds ?? DEFAULT_READY_TIMEOUT_SECONDS);
    const outcome = yield* Effect.raceFirst(
      waitReady.pipe(Effect.as("ready" as const)),
      Deferred.await(exited).pipe(Effect.as("exited" as const)),
    ).pipe(Effect.timeoutOption(timeout));

    if (Option.isSome(outcome) && outcome.value === "ready") {
      yield* markReady(id);
      const service = owned.get(id)?.service ?? entry.service;
      return { id, state: service.state, reused: false, url: service.url, ports: service.ports };
    }
    const exitedFirst = Option.isSome(outcome);
    const logTail = tail(entry);
    yield* stopEntry(id, exitedFirst ? "Exited before it was ready." : "Never became ready.");
    return yield* new AgentServiceError({
      reason: exitedFirst ? "exited" : "ready-timeout",
      message: exitedFirst
        ? `${input.name} exited before it was ready.`
        : `${input.name} was not ready within ${Duration.toSeconds(timeout)} s; it was stopped.`,
      logTail,
    });
  });

  const addLease = (id: string, leaseId: string, holder: string, threadId: ThreadId | null) =>
    update(id, (service, now) => {
      if (service.leases.some((lease) => lease.id === leaseId)) return service;
      const leases = [...service.leases, { id: leaseId, holder, threadId, since: now }];
      return { ...service, leases, idleSince: nextIdleSince(leases, service.idleSince, now) };
    });

  const removeLease = (id: string, leaseId: string) =>
    update(id, (service, now) => {
      const leases = service.leases.filter((lease) => lease.id !== leaseId);
      return { ...service, leases, idleSince: nextIdleSince(leases, service.idleSince, now) };
    });

  const agentSvc = (args: ReadonlyArray<string>) =>
    runner.run({ command: "agent-svc", args, timeout: Duration.seconds(30) }).pipe(
      Effect.mapError(
        (cause) =>
          new AgentServiceError({
            reason: "unsupported",
            message: "This service belongs to agent-svc, which is not available here.",
            cause,
          }),
      ),
    );

  const down: AgentServices["Service"]["down"] = Effect.fn("AgentServices.down")(function* (input) {
    const service = yield* resolveName(input.id);
    if (service.source === "agent-svc") {
      const output = yield* agentSvc(["down", service.name]);
      yield* readAgentSvc;
      return output.code === 0;
    }
    return yield* stopEntry(service.id, null);
  });

  const logs: AgentServices["Service"]["logs"] = Effect.fn("AgentServices.logs")(function* (input) {
    const service = yield* resolveName(input.id);
    const limit = input.limit ?? 200;
    const sinceSeconds = input.sinceSeconds ?? 300;
    if (service.source === "agent-svc") {
      const output = yield* agentSvc([
        "logs",
        service.name,
        "--since",
        `${sinceSeconds}s`,
        ...(input.grep === undefined ? [] : ["--grep", input.grep]),
      ]);
      const lines = output.stdout.split("\n").filter((line) => line.length > 0);
      return { lines: lines.slice(-limit), truncated: lines.length > limit };
    }
    const entry = owned.get(service.id);
    if (entry === undefined) return yield* notFound(input.id);
    const since = (yield* Clock.currentTimeMillis) - sinceSeconds * 1_000;
    const pattern = input.grep === undefined ? null : safeRegex(input.grep);
    const lines = entry.logs
      .filter((line) => line.at >= since && (pattern === null || pattern.test(line.text)))
      .map((line) => line.text);
    return { lines: lines.slice(-limit), truncated: lines.length > limit };
  });

  const setKeep: AgentServices["Service"]["setKeep"] = Effect.fn("AgentServices.setKeep")(
    function* (input) {
      const service = yield* resolveName(input.id);
      if (service.source !== "t3") {
        return yield* new AgentServiceError({
          reason: "unsupported",
          message: "agent-svc decides its services' lifetime itself.",
        });
      }
      yield* update(service.id, (current) => ({ ...current, keep: input.keep }));
    },
  );

  const setCommandKind: AgentServices["Service"]["setCommandKind"] = Effect.fn(
    "AgentServices.setCommandKind",
  )(function* (override) {
    overrides = [
      ...overrides.filter(
        (existing) =>
          existing.projectId !== override.projectId || existing.signature !== override.signature,
      ),
      override,
    ];
    yield* encodeOverrides({ commandKindOverrides: overrides }).pipe(
      Effect.flatMap((text) => fileSystem.writeFileString(overridesPath, text)),
      Effect.catch((cause) => Effect.logWarning("agent services overrides not saved", cause)),
    );
    yield* publish;
  });

  const recordJob = (id: string, job: AgentServiceJob) =>
    update(id, (service) => {
      const others = service.recentJobs.filter((existing) => existing.id !== job.id);
      const isNew = others.length === service.recentJobs.length;
      return {
        ...service,
        recentJobs: [job, ...others].slice(0, RECENT_JOBS_KEPT),
        jobCount: service.jobCount + (isNew ? 1 : 0),
      };
    });

  const runJob: AgentServices["Service"]["runJob"] = Effect.fn("AgentServices.runJob")(
    function* (input) {
      const used: AgentService[] = [];
      for (const name of input.uses ?? []) {
        const service = yield* resolveName(name);
        if (service.state !== "ready") {
          return yield* new AgentServiceError({
            reason: "not-ready",
            message: `${name} is ${service.state}, not ready. Check service_status or service_logs.`,
          });
        }
        used.push(service);
      }
      const startedMs = yield* Clock.currentTimeMillis;
      jobCounter += 1;
      const jobId = `job:${startedMs}:${jobCounter}`;
      const startedAt = yield* nowIso;
      const job = (endedAt: string | null, exitCode: number | null): AgentServiceJob => ({
        id: jobId,
        command: input.command,
        threadId: input.threadId,
        startedAt,
        endedAt,
        exitCode,
      });
      const t3Used = used.filter((service) => service.source === "t3");
      yield* Effect.forEach(t3Used, (service) =>
        addLease(service.id, jobId, input.command, input.threadId).pipe(
          Effect.andThen(recordJob(service.id, job(null, null))),
        ),
      );
      const cwd = input.cwd ?? input.defaultCwd ?? undefined;
      const output = yield* runner
        .run({
          command: "/bin/sh",
          args: ["-c", input.command],
          cwd,
          timeout: Duration.seconds(input.timeoutSeconds ?? DEFAULT_JOB_TIMEOUT_SECONDS),
          timeoutBehavior: "timedOutResult",
          maxOutputBytes: JOB_OUTPUT_BYTES,
          outputMode: "truncate",
          ...(input.threadId === null
            ? {}
            : { env: { ...environment, T3CODE_THREAD_ID: input.threadId } }),
        })
        .pipe(Effect.result);
      const exitCode =
        output._tag === "Success" && output.success.code !== null
          ? Number(output.success.code)
          : null;
      const endedAt = yield* nowIso;
      yield* Effect.forEach(t3Used, (service) =>
        removeLease(service.id, jobId).pipe(
          Effect.andThen(recordJob(service.id, job(endedAt, exitCode))),
        ),
      );
      if (output._tag === "Failure") {
        return yield* new AgentServiceError({
          reason: "spawn-failed",
          message: "The job did not start.",
          cause: output.failure,
        });
      }
      const result = output.success;
      const stderr = result.stderr.trim();
      return {
        exitCode,
        timedOut: result.timedOut,
        durationMs: (yield* Clock.currentTimeMillis) - startedMs,
        output: stderr.length === 0 ? result.stdout : `${result.stdout}\n[stderr]\n${stderr}`,
        truncated: result.stdoutTruncated || result.stderrTruncated,
      };
    },
  );

  const releaseThread: AgentServices["Service"]["releaseThread"] = Effect.fn(
    "AgentServices.releaseThread",
  )(function* (threadId) {
    const now = yield* nowIso;
    for (const [id, entry] of owned) {
      if (entry.service.state === "stopped") continue;
      const released = releaseOwnerLease(entry.service, threadId, now);
      if (released.service === entry.service) continue;
      entry.service = released.service;
      if (released.stop) yield* stopEntry(id, null);
    }
    yield* publish;
  });

  const readAgentSvc = Effect.gen(function* () {
    if (agentSvcDir === null) return;
    const names = yield* fileSystem.readDirectory(agentSvcDir).pipe(Effect.orElseSucceed(() => []));
    const services: AgentService[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const text = yield* fileSystem
        .readFileString(path.join(agentSvcDir, name))
        .pipe(Effect.orElseSucceed(() => ""));
      const file = Option.getOrNull(decodeAgentSvcState(text));
      if (file === null) continue;
      const thread = file.owner?.thread?.trim();
      services.push({
        id: `agent-svc:${file.name}`,
        name: file.name,
        source: "agent-svc",
        state: file.state,
        command: typeof file.command === "string" ? file.command : file.command.join(" "),
        cwd: file.cwd ?? null,
        ownerThreadId: thread ? ThreadId.make(thread) : null,
        readiness: null,
        startedAt: file.startedAt,
        readyAt: file.readyAt ?? null,
        stoppedAt: file.stoppedAt ?? null,
        unhealthySince: file.unhealthySince ?? null,
        ports: (file.ports ?? []).filter((port) => port > 0),
        url: file.url ?? null,
        leases: (file.leases ?? []).map((lease) => ({
          id: lease.id,
          holder: lease.holder,
          threadId: lease.thread ? ThreadId.make(lease.thread) : null,
          since: lease.since,
        })),
        recentJobs: [],
        jobCount: file.jobCount ?? 0,
        idleSince: file.idleSince ?? null,
        idleTimeoutMinutes: Math.max(1, Math.round((file.idleSeconds ?? 1_800) / 60)),
        keep: false,
        heavy: file.heavy ?? false,
        cpu: file.cpuPercent == null ? [] : [file.cpuPercent],
        lastError: file.lastError ?? null,
      });
    }
    agentSvcServices = services.toSorted((a, b) => a.name.localeCompare(b.name));
    yield* publish;
  });

  const cpuTicks = new Map<string, { ticks: number; at: number }>();
  const sample = Effect.gen(function* () {
    for (const [id, entry] of owned) {
      if (entry.service.state === "stopped" || entry.pid === null) continue;
      const at = yield* Clock.currentTimeMillis;
      if (isIdleExpired(entry.service, at)) {
        yield* stopEntry(id, null);
        continue;
      }
      const ticks = yield* groupCpuTicks(entry.pid);
      const previous = cpuTicks.get(id);
      if (ticks !== null) cpuTicks.set(id, { ticks, at });
      const cpu =
        ticks === null || previous === undefined
          ? null
          : Math.round(((ticks - previous.ticks) / ((at - previous.at) / 1_000)) * 10) / 10;
      // Re-probe with a TCP connect where a port is known, so health checks stay out of its logs.
      const healthPort = entry.service.ports[0];
      const healthy =
        entry.service.state === "starting" ||
        entry.service.readiness?.kind === "log" ||
        entry.service.readiness?.kind === "command"
          ? null
          : healthPort === undefined
            ? yield* probeOnce(entry)
            : yield* tcpOpen(healthPort);
      const ports = yield* listeningPorts(entry.pid);
      yield* update(id, (service, now) => ({
        ...service,
        cpu:
          cpu === null ? service.cpu : [...service.cpu, Math.max(0, cpu)].slice(-CPU_SAMPLES_KEPT),
        ports: ports.length > 0 ? ports : service.ports,
        ...(healthy === null || service.state === "stopped"
          ? {}
          : healthy
            ? { state: "ready" as const, unhealthySince: null }
            : { state: "unhealthy" as const, unhealthySince: service.unhealthySince ?? now }),
      }));
    }
    yield* readAgentSvc;
  });

  yield* forkParked(sample.pipe(Effect.repeat(Schedule.spaced(TICK))));

  return AgentServices.of({
    snapshot: SubscriptionRef.get(ref),
    changes: SubscriptionRef.changes(ref),
    up,
    down,
    logs,
    setKeep,
    setCommandKind,
    runJob,
    releaseThread,
    resolveName,
  });
});

export const layer = Layer.effect(AgentServices, make);

/** No services and no way to start one: for hosts and tests that never run them. */
export const layerUnavailable = Layer.sync(AgentServices, () => {
  const unavailable = Effect.fn("AgentServices.unavailable")(function* () {
    return yield* new AgentServiceError({
      reason: "unsupported",
      message: "Services are not available here.",
    });
  });
  const ignored = Effect.fn("AgentServices.ignored")(function* () {});
  const empty: AgentServicesSnapshot = { services: [], commandKindOverrides: [] };
  return AgentServices.of({
    snapshot: Effect.succeed(empty),
    changes: Stream.make(empty),
    up: unavailable,
    down: unavailable,
    logs: unavailable,
    setKeep: unavailable,
    setCommandKind: ignored,
    runJob: unavailable,
    releaseThread: ignored,
    resolveName: unavailable,
  });
});

const THREAD_SCOPE_ENDS = new Set(["thread.settled", "thread.archived", "thread.deleted"]);

/** A thread's services live as long as the thread is active; settling ends the scope. */
export const releaseOnThreadEnd = Effect.gen(function* () {
  const services = yield* AgentServices;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      THREAD_SCOPE_ENDS.has(event.type) ? services.releaseThread(event.threadId) : Effect.void,
    ).pipe(
      Effect.catch((cause) => Effect.logWarning("agent services stopped following threads", cause)),
    ),
  );
});
