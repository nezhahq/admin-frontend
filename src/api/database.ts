import { FetcherError, FetcherMethod, fetcher } from "./api"

// Types mirror the dashboard swagger (controller/database.go).

export type DatabaseJobState =
    | "idle"
    | "deleting"
    | "vacuuming"
    /** Rows deleted; the dashboard restarts and compacts the database while starting. */
    | "restarting"
    | "succeeded"
    | "failed"

/** No compaction, compaction right away, or compaction while the dashboard restarts. */
export type VacuumMode = "none" | "online" | "restart"

/** Why the server recommends a mode (a stable code, translated by the client). */
export type RecommendationReason = "short" | "long" | "restart_unavailable" | "incremental"

/** Who started a job; "" (idle jobs, older dashboards) means manual. */
export type JobTrigger = "" | "manual" | "auto"

/** Why the VACUUM after a cleanup did not run; "" when it ran. */
export type VacuumSkipped = "" | "not_requested" | "insufficient_disk"

export interface DatabaseCleanupJob {
    state: DatabaseJobState
    retention_days: number
    vacuum: boolean
    /** Missing on dashboards before the compaction choice ("" for an idle job): derive it from vacuum. */
    vacuum_mode?: VacuumMode | ""
    deleted_rows: number
    freed_size: number
    vacuum_skipped: VacuumSkipped
    /** A compaction without a cleanup (POST /database/compact): nothing is deleted. */
    compact_only?: boolean
    /** "auto" for the daily automatic cleanup; missing on older dashboards. */
    trigger?: JobTrigger
    /** RFC3339, "" before the first job. */
    started_at: string
    finished_at: string
    error: string
}

export interface HistoryCleanupEstimate {
    retention_days: number
    deletable_rows: number
    estimated_free_size: number
    /** Temporary disk space the VACUUM after the cleanup needs. */
    vacuum_required_size: number
    /** The row count timed out and was approximated from the id range. */
    approximate: boolean
    // The fields below are missing on dashboards before the compaction choice.
    /** Expected database size after the cleanup and a compaction. */
    size_after?: number
    /** Expected duration of an online compaction, i.e. how long the dashboard stalls. */
    online_vacuum_seconds?: number
    /** Expected downtime when compacting during a restart. */
    restart_downtime_seconds?: number
    recommended_vacuum_mode?: Exclude<VacuumMode, "none">
    recommendation_reason?: RecommendationReason
}

export interface DatabaseUsage {
    db_size: number
    free_pages_size: number
    /** Free space on the database's file system; read it through knownDiskFree. */
    disk_free: number
    /**
     * Whether disk_free was measured: a full disk is also 0. Missing from
     * dashboards that report an unknown free space as 0.
     */
    disk_free_known?: boolean
    /** False with TSDB enabled or without the table: only the size is shown. */
    history_available: boolean
    history_rows: number
    /** RFC3339, "" without history. */
    history_oldest_at: string
    /** The dashboard can restart itself (restart entry set, under systemd or in a container). */
    restart_available?: boolean
    /**
     * The database needs one full compaction, but an online one takes too long,
     * so the weekly maintenance and POST /maintenance skip it: compact while
     * restarting. Computed on every request; missing means false (older dashboards too).
     */
    vacuum_recommended?: boolean
    /**
     * The dashboard has POST /database/compact. Dashboards that only report
     * vacuum_recommended lack the route; missing means false.
     */
    compact_available?: boolean
    /**
     * The database is in SQLite incremental auto_vacuum mode: an online
     * compaction reclaims free pages in small batches without locking it.
     * Missing means false (older databases and dashboards).
     */
    incremental_vacuum?: boolean
    /**
     * Retention of the daily automatic cleanup, 0 when it is off. Always sent
     * by dashboards that have the setting; missing on older ones.
     */
    auto_retention_days?: number
    /** Present only when retention_days was passed. */
    estimate?: HistoryCleanupEstimate
    /**
     * The last cleanup or compaction started from the admin panel. On
     * dashboards without auto_job it may also hold an automatic cleanup
     * (trigger "auto").
     */
    job: DatabaseCleanupJob
    /**
     * The last (or running) daily automatic cleanup, kept apart from job so
     * neither overwrites the other; idle before the first run. Missing on
     * older dashboards.
     */
    auto_job?: DatabaseCleanupJob
}

export interface HistoryCleanupRequest {
    retention_days: number
    vacuum_mode: VacuumMode
    /** For dashboards before vacuum_mode; newer ones prefer vacuum_mode. */
    vacuum: boolean
}

export const DATABASE_USAGE_KEY = "/api/v1/database/usage"
export const HISTORY_CLEANUP_PATH = "/api/v1/database/history-cleanup"
export const DATABASE_COMPACT_PATH = "/api/v1/database/compact"
export const HISTORY_RETENTION_PATH = "/api/v1/database/history-retention"

/** The modes of a compaction alone: it always compacts. */
export type CompactMode = Exclude<VacuumMode, "none">

export interface DatabaseCompactRequest {
    vacuum_mode: CompactMode
}

export const RETENTION_MIN_DAYS = 1
export const RETENTION_MAX_DAYS = 3650
export const RETENTION_DEFAULT_DAYS = 30
export const RETENTION_PRESETS = [30, 90, 180] as const
/** The automatic cleanup is either off (0) or keeps at least this many days. */
export const AUTO_RETENTION_MIN_DAYS = 7
export const AUTO_RETENTION_MAX_DAYS = 3650
/** Days filled in when the automatic cleanup is switched on. */
export const AUTO_RETENTION_DEFAULT_DAYS = 30
/** Below this the 30-day charts lose data; the 30-day status bar does not. */
export const RETENTION_FULL_CHART_DAYS = 30
/** Below this the 7-day charts lose data as well. */
export const RETENTION_WEEK_CHART_DAYS = 7

/** Consecutive failed polls of a running cleanup before the page shows the error. */
export const POLL_FAILURE_LIMIT = 3

export const getDatabaseUsage = (retentionDays?: number) =>
    fetcher<DatabaseUsage>(
        FetcherMethod.GET,
        DATABASE_USAGE_KEY,
        retentionDays === undefined ? null : { retention_days: retentionDays },
    )

export const startHistoryCleanup = (retentionDays: number, mode: VacuumMode) =>
    fetcher<DatabaseCleanupJob>(FetcherMethod.POST, HISTORY_CLEANUP_PATH, {
        retention_days: retentionDays,
        vacuum_mode: mode,
        // An older dashboard ignores vacuum_mode; it never offers "restart".
        vacuum: mode !== "none",
    } satisfies HistoryCleanupRequest)

/**
 * Compacts the database without deleting anything. Only dashboards that set
 * vacuum_recommended have the endpoint; older ones answer 404.
 */
export const startCompaction = (mode: CompactMode) =>
    fetcher<DatabaseCleanupJob>(FetcherMethod.POST, DATABASE_COMPACT_PATH, {
        vacuum_mode: mode,
    } satisfies DatabaseCompactRequest)

export interface HistoryRetentionRequest {
    /** 0 turns the automatic cleanup off. */
    retention_days: number
}

/**
 * Saves the retention of the daily automatic cleanup (0 turns it off). It takes
 * effect at the next scheduled run; nothing is deleted right away.
 */
export const setHistoryRetention = (retentionDays: number) =>
    fetcher<HistoryRetentionRequest>(FetcherMethod.PUT, HISTORY_RETENTION_PATH, {
        retention_days: retentionDays,
    } satisfies HistoryRetentionRequest)

/** Dashboards with the automatic cleanup always send its retention, 0 included. */
export function supportsAutoCleanup(usage: DatabaseUsage | undefined): boolean {
    return typeof usage?.auto_retention_days === "number"
}

export function isAutoJob(job: DatabaseCleanupJob | undefined): boolean {
    return job?.trigger === "auto"
}

/**
 * The automatic cleanup to show: auto_job where the dashboard keeps it apart,
 * otherwise the shared job when it was started automatically.
 */
export function autoJobOf(usage: DatabaseUsage | undefined): DatabaseCleanupJob | undefined {
    if (!usage) return undefined
    if (usage.auto_job) return usage.auto_job
    return isAutoJob(usage.job) ? usage.job : undefined
}

/** A cleanup or compaction of either kind is running: the maintenance lock is taken. */
export function anyJobRunning(usage: DatabaseUsage | undefined): boolean {
    return isJobRunning(usage?.job.state) || isJobRunning(usage?.auto_job?.state)
}

/**
 * The database reclaims space incrementally: compacting now does not lock it
 * and needs no temporary copy. Decided by fields, never by message text.
 */
export function isIncrementalVacuum(usage: DatabaseUsage | undefined): boolean {
    return (
        usage?.incremental_vacuum === true ||
        usage?.estimate?.recommendation_reason === "incremental"
    )
}

/** Parses the automatic cleanup's days; null unless an integer in range (0 is "off", not typed). */
export function parseAutoRetentionDays(input: string): number | null {
    const v = input.trim()
    if (!/^\d+$/.test(v)) return null
    const n = Number(v)
    if (n < AUTO_RETENTION_MIN_DAYS || n > AUTO_RETENTION_MAX_DAYS) return null
    return n
}

/** The compaction alone is offered only where the server recommends it and has the route. */
export function canCompact(usage: DatabaseUsage | undefined): boolean {
    return usage?.vacuum_recommended === true && usage.compact_available === true
}

/** A compaction that "succeeded" without compacting because the disk was too small. */
export function compactionSkippedForDisk(job: DatabaseCleanupJob): boolean {
    return (
        !!job.compact_only &&
        job.state === "succeeded" &&
        job.vacuum_skipped === "insufficient_disk"
    )
}

export function isJobRunning(state: DatabaseJobState | undefined): boolean {
    return state === "deleting" || state === "vacuuming" || state === "restarting"
}

export function jobVacuumMode(job: DatabaseCleanupJob): VacuumMode {
    // "" from a dashboard that sends the field for a job without a mode (idle)
    return job.vacuum_mode || (job.vacuum ? "online" : "none")
}

/**
 * The mode to preselect: the server's recommendation, restart only when the
 * dashboard can restart itself, nothing when the disk is too small to compact.
 */
export function defaultVacuumMode(usage: DatabaseUsage | undefined): VacuumMode {
    if (
        usage?.estimate?.recommended_vacuum_mode === "restart" &&
        usage.restart_available &&
        !vacuumBlockedByDisk(usage, "restart")
    )
        return "restart"
    if (!vacuumBlockedByDisk(usage, "online")) return "online"
    return "none"
}

/** Dashboards older than this feature answer the usage request with 404. */
export function isUnsupportedError(e: unknown): boolean {
    return e instanceof FetcherError && e.status === 404
}

/** Parses the custom retention input; null unless it is an integer in range. */
export function parseRetentionDays(input: string): number | null {
    const v = input.trim()
    if (!/^\d+$/.test(v)) return null
    const n = Number(v)
    if (n < RETENTION_MIN_DAYS || n > RETENTION_MAX_DAYS) return null
    return n
}

/**
 * Temporary disk space a compaction in this mode needs after the cleanup.
 * On an incremental database the server reports 0, which is the online
 * reclaim; compacting while restarting still runs a full VACUUM, which writes
 * a compacted copy and journals the overwritten pages, so it needs about the
 * database plus its size after the cleanup (the server's formula elsewhere).
 */
export function vacuumRequiredSize(usage: DatabaseUsage | undefined, mode: CompactMode): number {
    const e = usage?.estimate
    if (!e) return 0
    if (!isIncrementalVacuum(usage)) return e.vacuum_required_size
    if (mode === "online") return 0
    if (e.vacuum_required_size > 0) return e.vacuum_required_size
    return usage!.db_size + (e.size_after ?? usage!.db_size)
}

/**
 * The free disk space, or null when the dashboard could not read it. A
 * measured 0 is a full disk: reading every 0 as unknown let the page offer
 * VACUUM on a full disk. Dashboards without disk_free_known send 0 for
 * unknown, so there 0 stays unknown.
 */
export function knownDiskFree(usage: DatabaseUsage | undefined): number | null {
    if (!usage) return null
    if (usage.disk_free_known !== undefined) return usage.disk_free_known ? usage.disk_free : null
    return usage.disk_free > 0 ? usage.disk_free : null
}

/** VACUUM needs a temporary copy; block it only when the free space is known to be short. */
export function vacuumBlockedByDisk(
    usage: DatabaseUsage | undefined,
    mode: CompactMode = "online",
): boolean {
    const free = knownDiskFree(usage)
    if (!usage?.estimate || free === null) return false
    return vacuumRequiredSize(usage, mode) > free
}

export function compactionRequiredSize(usage: DatabaseUsage, mode: CompactMode): number {
    if (mode === "online" && isIncrementalVacuum(usage)) return 0
    return usage.db_size + Math.max(usage.db_size - usage.free_pages_size, 0)
}

export function compactionBlockedByDisk(
    usage: DatabaseUsage | undefined,
    mode: CompactMode,
): boolean {
    const free = knownDiskFree(usage)
    return !!usage && free !== null && compactionRequiredSize(usage, mode) > free
}

/** Which friendly text replaces a raw error, or null to show the server's message. */
export type DatabaseErrorKind = "unauthorized" | "forbidden" | "unavailable"

// The HTTP status decides first: a 401/403 from the dashboard or a proxy in
// front of it may carry no JSON body and no status text (HTTP/2). Responses
// with HTTP 200 mark auth failures with fixed, untranslated codes (see useAuth);
// gateways answer 502-504 while the dashboard restarts or is busy.
export function databaseErrorKind(e: unknown): DatabaseErrorKind | null {
    if (e instanceof FetcherError && e.status === 401) return "unauthorized"
    if (e instanceof FetcherError && e.status === 403) return "forbidden"
    const message = e instanceof Error ? e.message : String(e ?? "")
    if (message.startsWith("ApiErrorUnauthorized") || message === "Unauthorized")
        return "unauthorized"
    if (message.startsWith("ApiErrorForbidden")) return "forbidden"
    if (e instanceof FetcherError && e.status >= 502 && e.status <= 504) return "unavailable"
    if (e instanceof TypeError) return "unavailable" // fetch() network failure
    return null
}
