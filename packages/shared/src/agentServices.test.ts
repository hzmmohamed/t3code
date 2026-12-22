import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  agentServiceAttention,
  classifyBackgroundCommand,
  commandSignature,
  heavyCapHolders,
  isIdleExpired,
  nextIdleSince,
  ownerLeaseId,
  partitionBackgroundWork,
  releaseOwnerLease,
} from "./agentServices.ts";

describe("classifyBackgroundCommand", () => {
  it.each([
    "ROUTELAB_DEV_SLOT=2 pnpm dev:stack > /tmp/routelab-2/stack.log 2>&1",
    "cd apps/web && pnpm run dev",
    "pnpm --filter web dev",
    "npm start",
    "vp run dev",
    "npx vite --port 5173",
    "pnpm exec vite",
    "next dev -p 3000",
    "docker compose up postgres",
    "python3 -m http.server 8000",
    "uvicorn app:app --reload",
    "python manage.py runserver",
    "tsc --watch",
    "nohup node_modules/.bin/vite > vite.log 2>&1 &",
    "pnpm dev | tee dev.log",
  ])("calls %s a service", (command) => {
    expect(classifyBackgroundCommand(command)).toBe("service");
  });

  it.each([
    "node measure.mjs r02",
    "pnpm test",
    "vite build",
    "pnpm dev:build",
    "docker compose up -d postgres",
    "rg -n TODO src",
    "sleep 60",
    "cargo build --release",
    "tail -f /tmp/stack.log",
  ])("calls %s a job", (command) => {
    expect(classifyBackgroundCommand(command)).toBe("job");
  });

  it("lets a remembered correction win in both directions", () => {
    const overrides = new Map([
      ["pnpm dev:stack", "job" as const],
      ["node worker.mjs", "service" as const],
    ]);
    expect(classifyBackgroundCommand("SLOT=3 pnpm run dev:stack > a.log", overrides)).toBe("job");
    expect(classifyBackgroundCommand("node worker.mjs --queue q", overrides)).toBe("service");
  });

  it("keys corrections by program and script, not env, flags or redirects", () => {
    expect(commandSignature("ROUTELAB_DEV_SLOT=2 pnpm run dev:stack > x.log 2>&1")).toBe(
      "pnpm dev:stack",
    );
    expect(commandSignature("docker compose -f a.yml up db")).toBe("docker compose up");
    expect(commandSignature("/usr/bin/node server.mjs --port 4")).toBe("node server.mjs");
  });

  it("splits only commands, never subagents or monitors", () => {
    const { jobs, services } = partitionBackgroundWork([
      { kind: "command", command: "pnpm dev" },
      { kind: "command", command: "node measure.mjs" },
      { kind: "monitor", command: "pnpm dev" },
      { kind: "subagent", description: "pnpm dev" },
    ]);
    expect(services).toEqual([{ kind: "command", command: "pnpm dev" }]);
    expect(jobs.map((task) => task.kind)).toEqual(["command", "monitor", "subagent"]);
  });
});

const T0 = Date.parse("2026-12-22T10:00:00.000Z");
const iso = (offsetMs: number) => DateTime.formatIso(DateTime.makeUnsafe(T0 + offsetMs));
const lease = (id: string) => ({ id, holder: id, threadId: null, since: iso(0) });
const service = (overrides: Partial<Parameters<typeof agentServiceAttention>[0]> = {}) => ({
  state: "ready" as const,
  leases: [] as ReturnType<typeof lease>[],
  idleSince: null as string | null,
  idleTimeoutMinutes: 30,
  unhealthySince: null as string | null,
  readyAt: iso(0) as string | null,
  lastError: null as string | null,
  keep: false,
  ...overrides,
});

describe("service lifetime", () => {
  it("starts the idle clock when the last lease ends and stops it on a new lease", () => {
    expect(nextIdleSince([], null, iso(5))).toBe(iso(5));
    expect(nextIdleSince([], iso(1), iso(5))).toBe(iso(1));
    expect(nextIdleSince([lease("job")], iso(1), iso(5))).toBeNull();
  });

  it("expires only after the idle timeout with no lease", () => {
    const idle = service({ idleSince: iso(0) });
    expect(isIdleExpired(idle, T0 + 29 * 60_000)).toBe(false);
    expect(isIdleExpired(idle, T0 + 30 * 60_000)).toBe(true);
    expect(isIdleExpired({ ...idle, leases: [lease("job")] }, T0 + 60 * 60_000)).toBe(false);
    expect(isIdleExpired({ ...idle, state: "stopped" }, T0 + 60 * 60_000)).toBe(false);
  });

  it("stops on settle unless kept or still used by another job", () => {
    const owned = service({ leases: [lease(ownerLeaseId("t1"))] });
    expect(releaseOwnerLease(owned, "t1", iso(9))).toMatchObject({
      stop: true,
      service: { leases: [], idleSince: iso(9) },
    });
    expect(releaseOwnerLease({ ...owned, keep: true }, "t1", iso(9)).stop).toBe(false);
    const shared = service({ leases: [lease(ownerLeaseId("t1")), lease("job:other")] });
    expect(releaseOwnerLease(shared, "t1", iso(9))).toMatchObject({
      stop: false,
      service: { idleSince: null },
    });
    expect(releaseOwnerLease(owned, "t2", iso(9)).stop).toBe(false);
  });

  it("asks for attention only when it means something", () => {
    const calm = { nowMs: T0 + 3_600_000, ownerSettled: false };
    expect(agentServiceAttention(service(), calm)).toBeNull();
    expect(agentServiceAttention(service({ idleSince: iso(0) }), calm)).toBeNull();
    expect(
      agentServiceAttention(service({ idleSince: iso(0) }), { ...calm, ownerSettled: true }),
    ).toBe("idle");
    const failing = service({ state: "unhealthy", unhealthySince: iso(0) });
    expect(agentServiceAttention(failing, { ...calm, nowMs: T0 + 10_000 })).toBeNull();
    expect(agentServiceAttention(failing, { ...calm, nowMs: T0 + 31_000 })).toBe("unhealthy");
    expect(
      agentServiceAttention(
        service({ state: "stopped", readyAt: null, lastError: "timeout" }),
        calm,
      ),
    ).toBe("never-ready");
  });

  it("names the heavy services holding the cap", () => {
    const heavy = (name: string, state: "ready" | "stopped" = "ready") => ({
      name,
      heavy: true,
      state,
    });
    expect(
      heavyCapHolders([heavy("a"), heavy("b"), { name: "vite", heavy: false, state: "ready" }]),
    ).toBeNull();
    expect(heavyCapHolders([heavy("a"), heavy("b"), heavy("c"), heavy("d", "stopped")])).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
