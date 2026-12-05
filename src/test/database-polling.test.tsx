// Polling behaviour with the real SWR scheduler (refreshInterval, error retry)
// and fake timers, so regressions in how failures reach SWR are caught.
import type { DatabaseCleanupJob, DatabaseUsage } from "@/api/database"
import DatabasePage from "@/routes/database"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { SWRConfig } from "swr"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    start: vi.fn(),
}))

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ profile: { role: 0 }, loading: false }) }))
vi.mock("@/components/settings-tab", () => ({ SettingsTab: () => null }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toasts) }))
vi.mock("@/api/database", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/api/database")>()),
    getDatabaseUsage: mocks.get,
    startHistoryCleanup: mocks.start,
}))

function job(state: DatabaseCleanupJob["state"]): DatabaseCleanupJob {
    return {
        state,
        retention_days: 30,
        // no compaction: the generic failure handling; tests set vacuum_mode otherwise
        vacuum: false,
        deleted_rows: 0,
        freed_size: 0,
        vacuum_skipped: "",
        started_at: "",
        finished_at: "",
        error: "",
    }
}

function usage(state: DatabaseCleanupJob["state"], withEstimate = false): DatabaseUsage {
    return {
        db_size: 1000,
        free_pages_size: 0,
        disk_free: 1 << 30,
        history_available: true,
        history_rows: 100,
        history_oldest_at: "",
        ...(withEstimate
            ? {
                  estimate: {
                      retention_days: 30,
                      deletable_rows: 50,
                      estimated_free_size: 500,
                      vacuum_required_size: 1000,
                      approximate: false,
                  },
              }
            : {}),
        job: job(state),
    }
}

const locked = () => Promise.reject(new Error("database is locked"))

let cacheMap: Map<string, unknown>

beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    cacheMap = new Map()
})

afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

function renderPage() {
    return render(
        <SWRConfig value={{ provider: () => cacheMap as never, dedupingInterval: 0 }}>
            <MemoryRouter>
                <DatabasePage />
            </MemoryRouter>
        </SWRConfig>,
    )
}

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const pollCalls = () => mocks.get.mock.calls.filter((c) => c[0] === undefined).length
const notice = () => screen.queryByText("Database.Cleanup.PollFailed")

test("polling keeps its 2 s rhythm through failures, reports the third and clears on recovery", async () => {
    mocks.get.mockResolvedValueOnce(usage("deleting"))
    renderPage()
    await tick(0)
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
    expect(pollCalls()).toBe(1)

    mocks.get.mockImplementation(locked)
    await tick(2000)
    await tick(2000)
    expect(pollCalls()).toBe(3)
    expect(notice()).toBeNull()

    await tick(2000)
    expect(pollCalls()).toBe(4)
    expect(notice()).toBeTruthy()
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
    expect(screen.queryByText("Results.ErrorFetchingResource")).toBeNull()

    // still the regular interval, not SWR's error backoff
    await tick(2000)
    await tick(2000)
    expect(pollCalls()).toBe(6)

    // recovery clears the notice and the count
    mocks.get.mockResolvedValueOnce(usage("vacuuming"))
    await tick(2000)
    expect(notice()).toBeNull()
    expect(screen.getByText("Database.Cleanup.Vacuuming")).toBeTruthy()
    mocks.get.mockImplementationOnce(locked)
    await tick(2000)
    expect(notice()).toBeNull()

    // a finished job stops polling
    mocks.get.mockResolvedValue({
        ...usage("succeeded"),
        job: { ...job("succeeded"), finished_at: "2000-01-01T00:00:00Z" },
    })
    await tick(2000)
    const calls = pollCalls()
    await tick(10000)
    expect(pollCalls()).toBe(calls)
    expect(screen.getByTestId("database-job-result")).toBeTruthy()
})

test("a failed poll right after starting the cleanup is tolerated", async () => {
    mocks.get.mockImplementation((days?: number) =>
        Promise.resolve(usage("idle", days !== undefined)),
    )
    mocks.start.mockResolvedValue(job("deleting"))
    renderPage()
    await tick(0)
    await tick(0)

    mocks.get.mockImplementation(locked)
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await tick(0)
    await tick(0)

    expect(mocks.start).toHaveBeenCalled()
    expect(pollCalls()).toBeGreaterThanOrEqual(2) // the revalidation after the POST failed
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
})

test("coming back to the page with a running job in the cache tolerates a failed poll", async () => {
    mocks.get.mockResolvedValueOnce(usage("deleting"))
    const first = renderPage()
    await tick(0)
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
    first.unmount()

    mocks.get.mockImplementation(locked)
    renderPage()
    // with cached data SWR revalidates on the next animation frame
    await tick(50)
    expect(pollCalls()).toBe(2)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
})

test("without a running job a failure is shown at once", async () => {
    mocks.get.mockImplementation(locked)
    renderPage()
    await tick(0)
    expect(screen.getByText("Results.ErrorFetchingResource")).toBeTruthy()
    expect(notice()).toBeNull()
})

test("a failed poll during an online compaction explains the stall at once", async () => {
    mocks.get.mockResolvedValueOnce({
        ...usage("vacuuming"),
        job: { ...job("vacuuming"), vacuum_mode: "online" },
    })
    renderPage()
    await tick(0)
    mocks.get.mockImplementation(() => Promise.reject(new Error("ApiErrorUnauthorized")))
    await tick(2000)
    expect(screen.getByText("Database.Cleanup.PollFailedOnline")).toBeTruthy()
    expect(screen.queryByText(/ApiErrorUnauthorized/)).toBeNull()
    // polling goes on and recovers
    mocks.get.mockResolvedValue({
        ...usage("succeeded"),
        job: { ...job("succeeded"), vacuum_mode: "online", finished_at: "2000-01-01T00:00:00Z" },
    })
    await tick(2000)
    expect(screen.queryByText("Database.Cleanup.PollFailedOnline")).toBeNull()
    expect(screen.getByTestId("database-job-result")).toBeTruthy()
})

test("a failed poll during an incremental compaction is not explained as a lock", async () => {
    mocks.get.mockResolvedValueOnce({
        ...usage("vacuuming"),
        incremental_vacuum: true,
        job: { ...job("vacuuming"), vacuum: true, vacuum_mode: "online" },
    })
    renderPage()
    await tick(0)
    mocks.get.mockImplementation(locked)
    await tick(2000)
    // the incremental reclaim does not lock the database: no stall notice
    expect(screen.queryByText("Database.Cleanup.PollFailedOnline")).toBeNull()
    expect(screen.queryByText("Database.Cleanup.PollFailedMaybeVacuuming")).toBeNull()
    await tick(2000)
    await tick(2000)
    // only repeated failures are reported, like for any other job
    expect(screen.getByText("Database.Cleanup.PollFailed")).toBeTruthy()
})

const restartJob = (
    state: DatabaseCleanupJob["state"],
    over: Partial<DatabaseCleanupJob> = {},
) => ({
    ...usage(state),
    job: { ...job(state), vacuum_mode: "restart" as const, ...over },
})
const overlay = () => screen.queryByText("Database.Restart.Title")

test("a brief disconnect while deleting does not count as the restart", async () => {
    mocks.get.mockResolvedValueOnce(restartJob("deleting"))
    renderPage()
    await tick(0)
    mocks.get.mockImplementationOnce(locked).mockImplementationOnce(locked)
    await tick(2000)
    await tick(2000)
    expect(overlay()).toBeNull()
    // back with the deletion still going: nothing happened
    mocks.get.mockResolvedValue(restartJob("deleting"))
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
})

test("a missed restarting state is caught after several failed polls in a row", async () => {
    mocks.get.mockResolvedValueOnce(restartJob("deleting"))
    renderPage()
    await tick(0)
    mocks.get.mockImplementation(locked)
    await tick(2000)
    await tick(2000)
    expect(overlay()).toBeNull()
    await tick(2000)
    expect(overlay()).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
    // the dashboard is back with the result of this cleanup
    mocks.get.mockResolvedValue(
        restartJob("succeeded", { deleted_rows: 10, finished_at: "2000-01-01T00:00:00Z" }),
    )
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByTestId("database-job-result").textContent).toContain(
        "Database.Result.RestartDone",
    )
})

test("the overlay lasts until this cleanup's final state, not while the old process answers", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchSpy)
    mocks.get.mockResolvedValue(restartJob("restarting"))
    renderPage()
    await tick(0)
    expect(overlay()).toBeTruthy()
    // the old process keeps answering "restarting" for a while: keep waiting
    await tick(20000)
    expect(overlay()).toBeTruthy()
    // then it goes down: still waiting, no error shown
    mocks.get.mockImplementation(locked)
    await tick(20000)
    expect(overlay()).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
    // the anonymous probe of the backup restore is not used here
    expect(fetchSpy).not.toHaveBeenCalled()
    mocks.get.mockResolvedValue(
        restartJob("failed", { error: "VACUUM failed", finished_at: "2000-01-01T00:00:00Z" }),
    )
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByTestId("database-job-result").textContent).toContain("VACUUM failed")
    vi.unstubAllGlobals()
})

test("a dashboard that does not come back ends in the timeout message", async () => {
    mocks.get.mockResolvedValueOnce(restartJob("restarting"))
    renderPage()
    await tick(0)
    mocks.get.mockImplementation(locked)
    await tick(4 * 60 * 1000)
    expect(screen.queryByText("Backup.Restart.Timeout")).toBeNull()
    await tick(60 * 1000 + 2000)
    expect(screen.getByText("Backup.Restart.Timeout")).toBeTruthy()
    expect(screen.getByText("Backup.Restart.GoToLogin")).toBeTruthy()
})

test("a failed poll while an online cleanup still reads as deleting says it may be compacting", async () => {
    mocks.get.mockResolvedValueOnce({
        ...usage("deleting"),
        job: { ...job("deleting"), vacuum_mode: "online" },
    })
    renderPage()
    await tick(0)
    mocks.get.mockImplementationOnce(locked)
    await tick(2000)
    expect(screen.getByText("Database.Cleanup.PollFailedMaybeVacuuming")).toBeTruthy()
    mocks.get.mockResolvedValue({
        ...usage("vacuuming"),
        job: { ...job("vacuuming"), vacuum_mode: "online" },
    })
    await tick(2000)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByText("Database.Cleanup.Vacuuming")).toBeTruthy()
})

const THIS_JOB = "2000-01-02T00:00:00Z"
const OLDER_JOB = "2000-01-01T00:00:00Z"
const thisRestart = (state: DatabaseCleanupJob["state"], over: Partial<DatabaseCleanupJob> = {}) =>
    restartJob(state, { started_at: THIS_JOB, ...over })

test("after the restart, idle or another job's result keeps waiting for this cleanup", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    expect(overlay()).toBeTruthy()

    // down for a while
    mocks.get.mockImplementation(locked)
    await tick(6000)
    expect(overlay()).toBeTruthy()

    // back, but the result is not loaded yet: no job
    mocks.get.mockResolvedValue(usage("idle"))
    await tick(2000)
    await tick(2000)
    expect(overlay()).toBeTruthy()
    const calls = pollCalls()
    await tick(2000)
    expect(pollCalls()).toBe(calls + 1) // still polling although idle

    // an older cleanup's result is not this one's
    mocks.get.mockResolvedValue(
        restartJob("succeeded", { started_at: OLDER_JOB, finished_at: "2000-01-01T01:00:00Z" }),
    )
    await tick(2000)
    expect(overlay()).toBeTruthy()
    expect(toasts.success).not.toHaveBeenCalled()

    // a failure while idle is cached does not surface either
    mocks.get.mockImplementationOnce(locked)
    await tick(2000)
    expect(overlay()).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()

    // this cleanup's final state ends the wait
    mocks.get.mockResolvedValue(
        thisRestart("succeeded", { deleted_rows: 7, finished_at: "2000-01-02T00:05:00Z" }),
    )
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByTestId("database-job-result").textContent).toContain(
        "Database.Result.RestartDone",
    )
    expect(toasts.success).toHaveBeenCalledTimes(1)
    // and polling stops
    const done = pollCalls()
    await tick(10000)
    expect(pollCalls()).toBe(done)
})

test("a suspected restart that was only a disconnect ends when the deletion reads again", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("deleting"))
    renderPage()
    await tick(0)
    mocks.get.mockImplementation(locked)
    await tick(6000)
    expect(overlay()).toBeTruthy()
    mocks.get.mockResolvedValue(thisRestart("deleting"))
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByText("Database.Cleanup.Deleting")).toBeTruthy()
})

test("a restart read straight through to its result is announced once", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    mocks.get.mockResolvedValue(
        thisRestart("failed", { error: "VACUUM failed", finished_at: "2000-01-02T00:05:00Z" }),
    )
    await tick(2000)
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(toasts.error).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("database-job-result").textContent).toContain("VACUUM failed")
})

test("a lasting idle state after the restart reports the lost result instead of waiting for the timeout", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    mocks.get.mockResolvedValue(usage("idle"))
    for (let i = 0; i < 9; i++) await tick(2000)
    expect(overlay()).toBeTruthy()
    expect(screen.queryByText("Database.Restart.ResultMissing")).toBeNull()
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByText("Database.Restart.ResultMissing")).toBeTruthy()
    expect(screen.queryByText("Backup.Restart.Timeout")).toBeNull()
    // and polling stops
    const calls = pollCalls()
    await tick(10000)
    expect(pollCalls()).toBe(calls)
})

test("another job's result lasting after the restart reports the lost result as well", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    mocks.get.mockResolvedValue(
        restartJob("succeeded", { started_at: OLDER_JOB, finished_at: "2000-01-01T01:00:00Z" }),
    )
    for (let i = 0; i < 9; i++) await tick(2000)
    expect(overlay()).toBeTruthy()
    expect(screen.queryByText("Database.Restart.ResultMissing")).toBeNull()
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByText("Database.Restart.ResultMissing")).toBeTruthy()
    expect(screen.queryByText("Backup.Restart.Timeout")).toBeNull()
    expect(toasts.success).not.toHaveBeenCalled()
    const calls = pollCalls()
    await tick(10000)
    expect(pollCalls()).toBe(calls)
})

test("idle polls and another job's result count together towards the lost result", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    mocks.get.mockResolvedValue(usage("idle"))
    for (let i = 0; i < 5; i++) await tick(2000)
    mocks.get.mockResolvedValue(
        restartJob("failed", { started_at: OLDER_JOB, finished_at: "2000-01-01T01:00:00Z" }),
    )
    for (let i = 0; i < 4; i++) await tick(2000)
    expect(overlay()).toBeTruthy()
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.getByText("Database.Restart.ResultMissing")).toBeTruthy()
    expect(toasts.error).not.toHaveBeenCalled()
})

test("idle polls interrupted by this cleanup's result still end normally", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    mocks.get.mockResolvedValue(usage("idle"))
    for (let i = 0; i < 5; i++) await tick(2000)
    mocks.get.mockResolvedValue(thisRestart("succeeded", { finished_at: "2000-01-02T00:05:00Z" }))
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(screen.queryByText("Database.Restart.ResultMissing")).toBeNull()
    expect(screen.getByTestId("database-job-result")).toBeTruthy()
})

test("another job's result read straight after restarting is neither announced nor taken as this one's", async () => {
    mocks.get.mockResolvedValueOnce(thisRestart("restarting"))
    renderPage()
    await tick(0)
    expect(overlay()).toBeTruthy()
    mocks.get.mockResolvedValue(
        restartJob("succeeded", { started_at: OLDER_JOB, finished_at: "2000-01-01T01:00:00Z" }),
    )
    await tick(2000)
    await tick(2000)
    expect(overlay()).toBeTruthy()
    expect(toasts.success).not.toHaveBeenCalled()
    expect(toasts.error).not.toHaveBeenCalled()

    mocks.get.mockResolvedValue(
        thisRestart("succeeded", { deleted_rows: 3, finished_at: "2000-01-02T00:05:00Z" }),
    )
    await tick(2000)
    expect(overlay()).toBeNull()
    expect(toasts.success).toHaveBeenCalledTimes(1)
})

test("an online cleanup followed by another job's result is not announced", async () => {
    mocks.get.mockResolvedValueOnce({
        ...usage("deleting"),
        job: { ...job("deleting"), vacuum_mode: "online", started_at: THIS_JOB },
    })
    renderPage()
    await tick(0)
    mocks.get.mockResolvedValue({
        ...usage("succeeded"),
        job: { ...job("succeeded"), vacuum_mode: "online", started_at: OLDER_JOB },
    })
    await tick(2000)
    expect(toasts.success).not.toHaveBeenCalled()
})

test("an automatic cleanup watched to its end is announced as automatic", async () => {
    const auto = (state: DatabaseCleanupJob["state"]) => ({
        ...usage(state),
        auto_retention_days: 30,
        job: {
            ...job(state),
            trigger: "auto" as const,
            vacuum_mode: "none" as const,
            started_at: THIS_JOB,
            ...(state === "succeeded"
                ? { vacuum_skipped: "not_requested" as const, finished_at: "2000-01-02T00:05:00Z" }
                : {}),
        },
    })
    mocks.get.mockResolvedValueOnce(auto("deleting"))
    renderPage()
    await tick(0)
    expect(screen.getByTestId("database-auto-running")).toBeTruthy()
    mocks.get.mockResolvedValue(auto("succeeded"))
    await tick(2000)
    expect(toasts.success).toHaveBeenCalledWith("Database.AutoCleanup.Finished")
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
})

const autoUsage = (
    state: DatabaseCleanupJob["state"],
    over: Partial<DatabaseCleanupJob> = {},
    retention = 30,
) => ({
    ...usage(state),
    auto_retention_days: retention,
    job: { ...job(state), ...over },
})

test("with the automatic cleanup on, an idle page notices a run that starts later", async () => {
    mocks.get.mockResolvedValue(autoUsage("idle"))
    renderPage()
    await tick(0)
    const idle = pollCalls()
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
    expect(screen.queryByTestId("database-auto-blocking")).toBeNull()
    // not at the fast job rhythm
    await tick(2000)
    expect(pollCalls()).toBe(idle)

    const running = {
        trigger: "auto" as const,
        vacuum_mode: "none" as const,
        started_at: THIS_JOB,
        deleted_rows: 5000,
    }
    mocks.get.mockResolvedValue(autoUsage("deleting", running))
    await tick(26000)
    expect(pollCalls()).toBe(idle)
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
    // the slow idle poll (30 s) picks up the run
    await tick(4000)
    expect(pollCalls()).toBeGreaterThan(idle)
    expect(screen.getByTestId("database-auto-running")).toBeTruthy()
    expect(screen.getByTestId("database-auto-blocking")).toBeTruthy()
    expect((screen.getByText("Database.Cleanup.Deleting") as HTMLButtonElement).disabled).toBe(true)

    // while it runs, the page polls at the job rhythm and sees it finish
    mocks.get.mockResolvedValue(
        autoUsage("succeeded", {
            ...running,
            vacuum_skipped: "not_requested",
            finished_at: "2000-01-02T00:05:00Z",
        }),
    )
    await tick(2000)
    expect(toasts.success).toHaveBeenCalledWith("Database.AutoCleanup.Finished")
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
    expect(screen.queryByTestId("database-auto-blocking")).toBeNull()
    expect(screen.getByText("Database.Cleanup.Run")).toBeTruthy()
})

test("with the automatic cleanup off, an idle page does not poll", async () => {
    mocks.get.mockResolvedValue(autoUsage("idle", {}, 0))
    renderPage()
    await tick(0)
    const idle = pollCalls()
    await tick(60000)
    expect(pollCalls()).toBe(idle)
})

// Dashboards that keep the automatic cleanup apart (auto_job): job holds only
// the manual jobs, and the two never overwrite each other.
const separate = (
    manual: DatabaseCleanupJob,
    autoState: DatabaseCleanupJob["state"],
    over: Partial<DatabaseCleanupJob> = {},
): DatabaseUsage => ({
    ...usage("idle"),
    auto_retention_days: 30,
    job: manual,
    auto_job:
        autoState === "idle"
            ? job("idle")
            : {
                  ...job(autoState),
                  trigger: "auto",
                  vacuum_mode: "none",
                  started_at: THIS_JOB,
                  ...over,
              },
})

test("a separate automatic cleanup is polled quickly, blocks the manual one and is announced", async () => {
    mocks.get.mockResolvedValueOnce(separate(job("idle"), "deleting", { deleted_rows: 1200 }))
    renderPage()
    await tick(0)
    expect(screen.getByTestId("database-auto-running")).toBeTruthy()
    expect(screen.getByTestId("database-auto-blocking")).toBeTruthy()
    const before = pollCalls()
    mocks.get.mockResolvedValue(
        separate(job("idle"), "succeeded", {
            vacuum_skipped: "not_requested",
            finished_at: "2000-01-02T00:05:00Z",
        }),
    )
    await tick(2000)
    expect(pollCalls()).toBeGreaterThan(before)
    expect(toasts.success).toHaveBeenCalledWith("Database.AutoCleanup.Finished")
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
    expect(screen.queryByTestId("database-auto-blocking")).toBeNull()
})
