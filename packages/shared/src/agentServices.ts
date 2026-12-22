import type {
  AgentBackgroundCommandKind,
  AgentCommandKindOverride,
  AgentService,
  AgentServiceLease,
  OrchestrationV2PendingBackgroundTask,
} from "@t3tools/contracts";

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "vp", "turbo"]);
const WRAPPERS = new Set(["exec", "nohup", "time", "env", "command", "setsid", "stdbuf"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** The command that keeps running: the last `&&`/`;` step, without env, wrappers or redirects. */
function runningStep(command: string): string[] {
  const firstLine = command.trim().split("\n")[0] ?? "";
  const steps = firstLine.split(/&&|;|\|\|/u);
  const last = (steps.at(-1) ?? "").replace(/\s&\s*$/u, "");
  // A pipe into `tee` or a log filter still runs the server on the left.
  const piped = last.split("|")[0] ?? "";
  const tokens = piped
    .replace(/\d?>>?\s*&?\S+/gu, " ")
    .replace(/<\s*\S+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (ENV_ASSIGNMENT.test(token) || WRAPPERS.has(token)) index += 1;
    else break;
  }
  return tokens.slice(index).map((token) => token.replace(/^["']|["']$/gu, ""));
}

/**
 * What a user's "this is (not) a service" correction is remembered by: the program and what it
 * runs, so `PORT=5 pnpm run dev:stack > a.log` and `pnpm dev:stack` share one.
 */
export function commandSignature(command: string): string {
  const tokens = runningStep(command).filter((token) => !token.startsWith("-"));
  const [program, ...rest] = tokens;
  if (program === undefined) return command.trim();
  const base = program.split("/").at(-1) ?? program;
  if (PACKAGE_MANAGERS.has(base)) {
    const args = rest[0] === "run" ? rest.slice(1) : rest;
    return [base, ...args.slice(0, 1)].join(" ");
  }
  if (base === "docker" && rest[0] === "compose") {
    const verb = rest.find((word) => /^(up|run|start|watch)$/u.test(word));
    return ["docker", "compose", verb ?? ""].join(" ").trim();
  }
  return [base, ...rest.slice(0, 1)].join(" ");
}

const SERVER_SCRIPT = /^(dev|start|serve|server|preview|watch)([:.\-_][\w:.-]*)?$/u;
const SERVER_PROGRAMS = new Set([
  "vite",
  "http-server",
  "live-server",
  "serve",
  "nodemon",
  "uvicorn",
  "gunicorn",
  "hypercorn",
  "redis-server",
  "postgres",
  "mongod",
  "ngrok",
  "webpack-dev-server",
  "json-server",
]);
/** `<program> <subcommand>` pairs that serve until stopped. */
const SERVER_SUBCOMMANDS = new Set([
  "next dev",
  "nuxt dev",
  "astro dev",
  "remix dev",
  "webpack serve",
  "wrangler dev",
  "netlify dev",
  "vercel dev",
  "storybook dev",
  "hugo server",
  "jekyll serve",
  "mkdocs serve",
  "rails server",
  "rails s",
  "flask run",
  "caddy run",
  "deno serve",
  "tsx watch",
  "cargo watch",
  "firebase emulators:start",
  "supabase start",
]);
/** One-shot steps that only look like servers: `vite build`, `pnpm dev:build`. */
const ONE_SHOT = /(^|[\s:.\-_])(build|test|lint|typecheck|check|install)([\s:.\-_]|$)/u;

/** Server-like by its text: §4.3's first guess, before any listening port is known. */
export function looksLikeServer(command: string): boolean {
  const tokens = runningStep(command);
  const [program, ...rest] = tokens;
  if (program === undefined) return false;
  const base = program.split("/").at(-1) ?? program;
  const words = tokens.join(" ");
  if (ONE_SHOT.test(rest.filter((token) => !token.startsWith("-")).join(" "))) return false;
  if (PACKAGE_MANAGERS.has(base)) {
    const args = rest.filter((token) => !token.startsWith("-"));
    // `pnpm --filter web dev` leaves the filter's value among the words.
    if (args.some((arg) => SERVER_SCRIPT.test(arg))) return true;
    // `pnpm exec vite`, `pnpm dlx serve`
    return (args[0] === "exec" || args[0] === "dlx") && looksLikeServer(args.slice(1).join(" "));
  }
  if (base === "npx" || base === "bunx") return looksLikeServer(rest.join(" "));
  if (SERVER_PROGRAMS.has(base)) return true;
  if (SERVER_SUBCOMMANDS.has(`${base} ${rest[0] ?? ""}`)) return true;
  if (base === "docker" || base === "docker-compose" || base === "podman-compose") {
    return /\bup\b/u.test(words) && !/\s(-d|--detach)\b/u.test(words);
  }
  if (/^python[\d.]*$/u.test(base) && /-m\s+(http\.server|uvicorn|flask\s+run)/u.test(words)) {
    return true;
  }
  if (/manage\.py\s+runserver/u.test(words)) return true;
  if (base === "php" && rest[0] === "-S") return true;
  return rest.includes("--watch") || rest.includes("serve");
}

export type CommandKindOverrides = ReadonlyMap<string, AgentBackgroundCommandKind>;

export function commandKindOverridesFor(
  overrides: ReadonlyArray<AgentCommandKindOverride>,
  projectId: string | null | undefined,
): CommandKindOverrides {
  return new Map(
    overrides
      .filter((override) => override.projectId === projectId)
      .map((override) => [override.signature, override.kind] as const),
  );
}

export function classifyBackgroundCommand(
  command: string,
  overrides: CommandKindOverrides = new Map(),
): AgentBackgroundCommandKind {
  return overrides.get(commandSignature(command)) ?? (looksLikeServer(command) ? "service" : "job");
}

type ClassifiedTask = Pick<
  OrchestrationV2PendingBackgroundTask,
  "kind" | "command" | "description"
>;

/** A background command the classifier calls a service; never a subagent or a monitor. */
export function isGuessedServiceTask(
  task: ClassifiedTask,
  overrides?: CommandKindOverrides,
): boolean {
  if (task.kind !== "command") return false;
  const command = task.command ?? task.description;
  return command !== undefined && classifyBackgroundCommand(command, overrides) === "service";
}

/** The pending roster minus guessed services, which the Services strip shows instead. */
export function partitionBackgroundWork<Task extends ClassifiedTask>(
  tasks: ReadonlyArray<Task>,
  overrides?: CommandKindOverrides,
): { readonly jobs: ReadonlyArray<Task>; readonly services: ReadonlyArray<Task> } {
  const jobs: Task[] = [];
  const services: Task[] = [];
  for (const task of tasks) (isGuessedServiceTask(task, overrides) ? services : jobs).push(task);
  return { jobs, services };
}

// Lifetime

export const DEFAULT_SERVICE_IDLE_MINUTES = 30;
export const DEFAULT_HEAVY_SERVICE_CAP = 3;
export const UNHEALTHY_ATTENTION_MS = 30_000;

export const OWNER_LEASE_PREFIX = "owner:";

export function ownerLeaseId(threadId: string): string {
  return `${OWNER_LEASE_PREFIX}${threadId}`;
}

/** A lease change keeps `idleSince` honest: null while leased, the release time once not. */
export function nextIdleSince(
  leases: ReadonlyArray<Pick<AgentServiceLease, "id">>,
  previous: string | null,
  nowIso: string,
): string | null {
  if (leases.length > 0) return null;
  return previous ?? nowIso;
}

type LifetimeView = Pick<
  AgentService,
  "state" | "leases" | "idleSince" | "idleTimeoutMinutes" | "unhealthySince" | "readyAt"
>;

/** No lease for the idle timeout: the reaper stops it. */
export function isIdleExpired(service: LifetimeView, nowMs: number): boolean {
  if (service.state === "stopped" || service.leases.length > 0 || service.idleSince === null) {
    return false;
  }
  return nowMs - Date.parse(service.idleSince) >= service.idleTimeoutMinutes * 60_000;
}

export type AgentServiceAttention = "unhealthy" | "never-ready" | "idle" | null;

/**
 * Only states that mean something: a probe failing for 30 s, a start that never got ready, or a
 * service nobody uses after its thread settled. Ready and leased is always calm.
 */
export function agentServiceAttention(
  service: LifetimeView & Pick<AgentService, "lastError">,
  input: { readonly nowMs: number; readonly ownerSettled: boolean },
): AgentServiceAttention {
  if (service.state === "unhealthy") {
    if (service.readyAt === null) return "never-ready";
    const since =
      service.unhealthySince === null ? input.nowMs : Date.parse(service.unhealthySince);
    return input.nowMs - since >= UNHEALTHY_ATTENTION_MS ? "unhealthy" : null;
  }
  if (service.state === "stopped")
    return service.readyAt === null && service.lastError !== null ? "never-ready" : null;
  if (input.ownerSettled && service.leases.length === 0 && service.idleSince !== null)
    return "idle";
  return null;
}

/** When the owner thread settles: its lease ends, and a service it does not keep stops. */
export function releaseOwnerLease<
  Service extends Pick<AgentService, "leases" | "idleSince" | "keep">,
>(
  service: Service,
  threadId: string,
  nowIso: string,
): { readonly service: Service; readonly stop: boolean } {
  const ownerId = ownerLeaseId(threadId);
  if (!service.leases.some((lease) => lease.id === ownerId)) return { service, stop: false };
  const leases = service.leases.filter((lease) => lease.id !== ownerId);
  return {
    service: { ...service, leases, idleSince: nextIdleSince(leases, service.idleSince, nowIso) },
    // Jobs from other threads still running keep it up; it stops once idle.
    stop: !service.keep && leases.length === 0,
  };
}

/** Heavy services past the cap, by name, so the refusal can say who holds the slots. */
export function heavyCapHolders(
  services: ReadonlyArray<Pick<AgentService, "name" | "heavy" | "state">>,
  cap: number = DEFAULT_HEAVY_SERVICE_CAP,
): ReadonlyArray<string> | null {
  const running = services.filter((service) => service.heavy && service.state !== "stopped");
  return running.length >= cap ? running.map((service) => service.name) : null;
}
