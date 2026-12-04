import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { FetcherError } from "../api/api"
import {
    DatabaseUsage,
    canCompact,
    compactionSkippedForDisk,
    databaseErrorKind,
    defaultVacuumMode,
    getDatabaseUsage,
    isJobRunning,
    isUnsupportedError,
    jobVacuumMode,
    knownDiskFree,
    parseRetentionDays,
    startCompaction,
    startHistoryCleanup,
    vacuumBlockedByDisk,
} from "../api/database"

const realFetch = globalThis.fetch

beforeEach(() => {
    Object.defineProperty(document, "cookie", {
        value: "nz-csrf=example-token",
        configurable: true,
    })
})

afterEach(() => {
    globalThis.fetch = realFetch
    vi.restoreAllMocks()
})

function respondWith(body: string, init: ResponseInit) {
    const fn = vi.fn(async () => new Response(body, init))
    globalThis.fetch = fn as unknown as typeof fetch
    return fn
}

const job = {
    state: "idle",
    retention_days: 0,
    vacuum: false,
    deleted_rows: 0,
    freed_size: 0,
    vacuum_skipped: "",
    started_at: "",
    finished_at: "",
    error: "",
} as const

function usage(over: Partial<DatabaseUsage> = {}): DatabaseUsage {
    return {
        db_size: 300 << 20,
        free_pages_size: 0,
        disk_free: 1 << 30,
        history_available: true,
        history_rows: 1000,
        history_oldest_at: "2026-01-01T00:00:00Z",
        job,
        ...over,
    }
}

test("the usage request passes retention_days only when given", async () => {
    const fn = respondWith(JSON.stringify({ success: true, data: usage() }), { status: 200 })
    await getDatabaseUsage()
    await getDatabaseUsage(90)
    // fetcher may also fire a token refresh; look at the usage calls only.
    const urls = fn.mock.calls
        .map((c) => String((c as unknown[])[0]))
        .filter((u) => u.includes("/database/usage"))
    expect(urls[0]).toBe("/api/v1/database/usage")
    expect(new URL(urls[1]).pathname).toBe("/api/v1/database/usage")
    expect(new URL(urls[1]).searchParams.get("retention_days")).toBe("90")
})

test("starting a cleanup posts the body with the CSRF header", async () => {
    const fn = respondWith(JSON.stringify({ success: true, data: { ...job, state: "deleting" } }), {
        status: 200,
    })
    const started = await startHistoryCleanup(30, "restart")
    expect(started.state).toBe("deleting")
    const [path, init] = fn.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe("/api/v1/database/history-cleanup")
    expect(init.method).toBe("POST")
    // vacuum mirrors the mode for dashboards that predate vacuum_mode
    expect(JSON.parse(String(init.body))).toEqual({
        retention_days: 30,
        vacuum_mode: "restart",
        vacuum: true,
    })
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("example-token")

    await startHistoryCleanup(90, "none")
    const body = JSON.parse(
        String(
            (fn.mock.calls[fn.mock.calls.length - 1] as unknown as [string, RequestInit])[1].body,
        ),
    )
    expect(body).toEqual({ retention_days: 90, vacuum_mode: "none", vacuum: false })
})

test("the job's mode falls back to the vacuum flag of older dashboards", () => {
    expect(jobVacuumMode({ ...job, vacuum: true })).toBe("online")
    expect(jobVacuumMode({ ...job, vacuum: false })).toBe("none")
    expect(jobVacuumMode({ ...job, vacuum: true, vacuum_mode: "restart" })).toBe("restart")
    expect(jobVacuumMode({ ...job, vacuum: false, vacuum_mode: "" })).toBe("none")
    expect(isJobRunning("restarting")).toBe(true)
})

test("the preselected mode follows the recommendation only where it can run", () => {
    const estimate = {
        retention_days: 30,
        deletable_rows: 10,
        estimated_free_size: 1,
        vacuum_required_size: 100,
        approximate: false,
        recommended_vacuum_mode: "restart" as const,
        recommendation_reason: "long" as const,
    }
    expect(defaultVacuumMode(usage({ estimate, restart_available: true }))).toBe("restart")
    expect(defaultVacuumMode(usage({ estimate, restart_available: false }))).toBe("online")
    expect(
        defaultVacuumMode(
            usage({
                estimate: { ...estimate, recommended_vacuum_mode: "online" },
                restart_available: true,
            }),
        ),
    ).toBe("online")
    // not enough disk for any compaction
    expect(defaultVacuumMode(usage({ estimate, restart_available: true, disk_free: 50 }))).toBe(
        "none",
    )
    // older dashboards: no recommendation
    expect(defaultVacuumMode(usage())).toBe("online")
})

test("a dashboard without the endpoint is recognised by the 404 status, not the text", async () => {
    respondWith(JSON.stringify({ success: false, error: "404 Not Found" }), { status: 404 })
    const err = await getDatabaseUsage().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FetcherError)
    expect((err as FetcherError).status).toBe(404)
    expect(isUnsupportedError(err)).toBe(true)

    respondWith(JSON.stringify({ success: false, error: "404 Not Found" }), { status: 500 })
    expect(isUnsupportedError(await getDatabaseUsage().catch((e: unknown) => e))).toBe(false)
    // A rejected CommonResponse (HTTP 200) is not a missing endpoint either.
    respondWith(JSON.stringify({ success: false, error: "permission denied" }), { status: 200 })
    expect(isUnsupportedError(await getDatabaseUsage().catch((e: unknown) => e))).toBe(false)
})

test("custom retention accepts whole days from 1 to 3650 only", () => {
    expect(parseRetentionDays("1")).toBe(1)
    expect(parseRetentionDays(" 45 ")).toBe(45)
    expect(parseRetentionDays("3650")).toBe(3650)
    for (const bad of ["", "0", "3651", "-1", "1.5", "1e2", "abc"]) {
        expect(parseRetentionDays(bad)).toBeNull()
    }
})

test("only deleting and vacuuming count as running", () => {
    expect(isJobRunning("deleting")).toBe(true)
    expect(isJobRunning("vacuuming")).toBe(true)
    for (const s of ["idle", "succeeded", "failed", undefined] as const) {
        expect(isJobRunning(s)).toBe(false)
    }
})

test("VACUUM is blocked only when the free disk space is known to be short", () => {
    const estimate = {
        retention_days: 30,
        deletable_rows: 10,
        estimated_free_size: 1,
        vacuum_required_size: 500,
        approximate: false,
    }
    expect(vacuumBlockedByDisk(usage({ disk_free: 400, estimate }))).toBe(true)
    expect(vacuumBlockedByDisk(usage({ disk_free: 500, estimate }))).toBe(false)
    expect(vacuumBlockedByDisk(usage({ disk_free: 0, estimate }))).toBe(false)
    expect(vacuumBlockedByDisk(usage({ disk_free: 400 }))).toBe(false)
    expect(vacuumBlockedByDisk(undefined)).toBe(false)
})

test("a full disk reported by the dashboard blocks VACUUM, an unknown free space does not", () => {
    const estimate = {
        retention_days: 30,
        deletable_rows: 10,
        estimated_free_size: 1,
        vacuum_required_size: 500,
        approximate: false,
    }
    expect(vacuumBlockedByDisk(usage({ disk_free: 0, disk_free_known: true, estimate }))).toBe(true)
    expect(vacuumBlockedByDisk(usage({ disk_free: 0, disk_free_known: false, estimate }))).toBe(
        false,
    )
    expect(knownDiskFree(usage({ disk_free: 0, disk_free_known: true }))).toBe(0)
    expect(knownDiskFree(usage({ disk_free: 0, disk_free_known: false }))).toBeNull()
    // Dashboards without disk_free_known report an unknown free space as 0.
    expect(knownDiskFree(usage({ disk_free: 0 }))).toBeNull()
    expect(knownDiskFree(usage({ disk_free: 400 }))).toBe(400)
    expect(knownDiskFree(undefined)).toBeNull()
})

test("raw auth codes and gateway failures map to friendly error kinds", () => {
    expect(databaseErrorKind(new Error("ApiErrorUnauthorized"))).toBe("unauthorized")
    expect(databaseErrorKind(new FetcherError("Unauthorized", 401))).toBe("unauthorized")
    expect(databaseErrorKind(new Error("ApiErrorForbidden: scope"))).toBe("forbidden")
    // by status, whatever the text: no status text over HTTP/2, a proxy's HTML page
    expect(databaseErrorKind(new FetcherError("HTTP 401", 401))).toBe("unauthorized")
    expect(databaseErrorKind(new FetcherError("Forbidden", 403))).toBe("forbidden")
    expect(databaseErrorKind(new FetcherError("HTTP 403", 403))).toBe("forbidden")
    expect(databaseErrorKind(new FetcherError("HTTP 502", 502))).toBe("unavailable")
    expect(databaseErrorKind(new FetcherError("HTTP 504", 504))).toBe("unavailable")
    expect(databaseErrorKind(new TypeError("Failed to fetch"))).toBe("unavailable")
    // the server's own (localized) messages are shown as they are
    expect(databaseErrorKind(new Error("another database cleanup is in progress"))).toBeNull()
    expect(databaseErrorKind(new FetcherError("boom", 500))).toBeNull()
})

test("a compaction posts only the mode to its own endpoint, never a retention", async () => {
    const fn = respondWith(
        JSON.stringify({
            success: true,
            data: { ...job, state: "vacuuming", vacuum: true, compact_only: true },
        }),
        { status: 200 },
    )
    const started = await startCompaction("online")
    expect(started.compact_only).toBe(true)
    const [path, init] = fn.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe("/api/v1/database/compact")
    expect(init.method).toBe("POST")
    expect(JSON.parse(String(init.body))).toEqual({ vacuum_mode: "online" })
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("example-token")
})

test("the compaction is offered only with both the recommendation and the route", () => {
    expect(canCompact(usage({ vacuum_recommended: true, compact_available: true }))).toBe(true)
    // a dashboard that recommends compacting but predates the route
    expect(canCompact(usage({ vacuum_recommended: true }))).toBe(false)
    expect(canCompact(usage({ vacuum_recommended: true, compact_available: false }))).toBe(false)
    expect(canCompact(usage({ compact_available: true }))).toBe(false)
    expect(canCompact(undefined)).toBe(false)
})

test("only a compaction that succeeded without space counts as skipped", () => {
    const done = { ...job, state: "succeeded" as const, compact_only: true }
    expect(compactionSkippedForDisk({ ...done, vacuum_skipped: "insufficient_disk" })).toBe(true)
    expect(compactionSkippedForDisk(done)).toBe(false)
    // a cleanup that skipped its compaction still deleted rows: not this case
    expect(
        compactionSkippedForDisk({
            ...done,
            compact_only: undefined,
            vacuum_skipped: "insufficient_disk",
        }),
    ).toBe(false)
})
