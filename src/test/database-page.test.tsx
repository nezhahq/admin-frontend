import { FetcherError } from "@/api/api"
import type { DatabaseCleanupJob, DatabaseUsage } from "@/api/database"
import DatabasePage from "@/routes/database"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
    auth: { profile: { role: 0 } as { role: number } | undefined, loading: false },
    swr: vi.fn(),
    start: vi.fn(),
    compact: vi.fn(),
    retention: vi.fn(),
    get: vi.fn(),
    cache: new Map<string, { data?: unknown }>(),
    success: vi.fn(),
    error: vi.fn(),
}))

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }))
vi.mock("@/components/settings-tab", () => ({ SettingsTab: () => null }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, unknown>) =>
            opts ? `${key} ${JSON.stringify(opts)}` : key,
    }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("sonner", () => ({
    toast: Object.assign(vi.fn(), { success: mocks.success, error: mocks.error }),
}))
vi.mock("swr", () => ({ default: mocks.swr, useSWRConfig: () => ({ cache: mocks.cache }) }))
vi.mock("@/api/database", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/api/database")>()),
    startHistoryCleanup: mocks.start,
    startCompaction: mocks.compact,
    setHistoryRetention: mocks.retention,
    getDatabaseUsage: mocks.get,
}))

function makeJob(over: Partial<DatabaseCleanupJob> = {}): DatabaseCleanupJob {
    return {
        state: "idle",
        retention_days: 0,
        vacuum: false,
        deleted_rows: 0,
        freed_size: 0,
        vacuum_skipped: "",
        started_at: "",
        finished_at: "",
        error: "",
        ...over,
    }
}

function makeUsage(over: Partial<DatabaseUsage> = {}): DatabaseUsage {
    return {
        db_size: 300 * 1024 * 1024,
        free_pages_size: 28672,
        disk_free: 8 * 1024 * 1024 * 1024,
        history_available: true,
        history_rows: 1_200_000,
        history_oldest_at: "2026-04-25T00:00:00Z",
        job: makeJob(),
        ...over,
    }
}

let usage: { data?: DatabaseUsage; error?: Error }
let deletableRows: (days: number) => number
let diskFree: number
let requiredSize: number
let incrementalDb: boolean | undefined
let restartAvailable: boolean | undefined
let estimateExtra: Record<string, unknown>
let vacuumRecommended: boolean | undefined
const usageMutate = vi.fn()

beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth = { profile: { role: 0 }, loading: false }
    usage = { data: makeUsage() }
    deletableRows = (days) => (days >= 180 ? 0 : Math.round(900_000 / days) * 30)
    diskFree = 8 * 1024 * 1024 * 1024
    requiredSize = 400 * 1024 * 1024
    incrementalDb = undefined
    restartAvailable = undefined
    estimateExtra = {}
    vacuumRecommended = undefined
    mocks.swr.mockImplementation((key: unknown) => {
        if (key === "/api/v1/database/usage")
            return { ...usage, mutate: usageMutate, isLoading: false }
        if (Array.isArray(key)) {
            const days = key[1] as number
            const rows = deletableRows(days)
            return {
                data: makeUsage({
                    disk_free: diskFree,
                    restart_available: restartAvailable,
                    vacuum_recommended: vacuumRecommended,
                    incremental_vacuum: incrementalDb,
                    estimate: {
                        ...estimateExtra,
                        retention_days: days,
                        deletable_rows: rows,
                        estimated_free_size: rows * 230,
                        vacuum_required_size: requiredSize,
                        approximate: false,
                    },
                }),
                isLoading: false,
            }
        }
        return { data: undefined, isLoading: false }
    })
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

function renderPage() {
    return render(
        <MemoryRouter>
            <DatabasePage />
        </MemoryRouter>,
    )
}

function estimateKeys(): unknown[][] {
    return mocks.swr.mock.calls.map((c) => c[0]).filter((k): k is unknown[] => Array.isArray(k))
}

test("members never fetch database data", () => {
    mocks.auth = { profile: { role: 1 }, loading: false }
    renderPage()
    expect(screen.queryByText("Database.Title")).toBeNull()
    for (const call of mocks.swr.mock.calls) expect(call[0]).toBeNull()
})

test("an older dashboard without the endpoint shows the unsupported notice", () => {
    usage = { error: new FetcherError("404 Not Found", 404) }
    renderPage()
    expect(screen.getByTestId("database-unsupported")).toBeTruthy()
    expect(screen.queryByTestId("database-cleanup")).toBeNull()
})

test("other errors are reported as fetch errors", () => {
    usage = { error: new FetcherError("boom", 500) }
    renderPage()
    expect(screen.queryByTestId("database-unsupported")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain("boom")
})

test("without SQLite history only the usage is shown and no estimate is requested", () => {
    usage = { data: makeUsage({ history_available: false, history_rows: 0 }) }
    renderPage()
    expect(screen.getByTestId("database-usage")).toBeTruthy()
    expect(screen.getByTestId("database-history-unavailable")).toBeTruthy()
    expect(screen.queryByTestId("database-cleanup")).toBeNull()
    expect(estimateKeys().every((k) => k === null)).toBe(true)
})

test("30 days is the default and the cleanup runs only after two confirmations", async () => {
    mocks.start.mockResolvedValue(makeJob({ state: "deleting", retention_days: 30, vacuum: true }))
    renderPage()
    expect((screen.getByDisplayValue("30") as HTMLInputElement).checked).toBe(true)
    expect(estimateKeys().some((k) => k[1] === 30)).toBe(true)
    expect(screen.getByTestId("database-estimate").textContent).toContain(
        'Database.Cleanup.Estimate {"rows":"900,000"',
    )

    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    expect(screen.getByText("Database.Confirm.Title")).toBeTruthy()
    expect(screen.getByTestId("database-confirm-mode").textContent).toContain(
        "Database.Confirm.ModeOnline",
    )
    expect(screen.getByRole("alertdialog").textContent).toContain("Database.Cleanup.Estimate {")
    expect(mocks.start).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    expect(screen.getByText("Database.Confirm.FinalTitle")).toBeTruthy()
    expect(screen.getByTestId("database-confirm-impact").textContent).toContain(
        "Database.Confirm.OnlineImpact",
    )
    expect(screen.getByText("Database.Confirm.GoBackup").getAttribute("href")).toBe(
        "/dashboard/settings/backup",
    )
    expect(mocks.start).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(30, "online"))
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Database.Cleanup.Started"))
    expect(usageMutate).toHaveBeenCalled()
})

test("cancelling the second confirmation does not clean up", () => {
    renderPage()
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    fireEvent.click(screen.getByText("Cancel"))
    expect(mocks.start).not.toHaveBeenCalled()
    expect(screen.queryByText("Database.Confirm.FinalTitle")).toBeNull()
})

test("choosing no compaction deletes only", async () => {
    mocks.start.mockResolvedValue(makeJob({ state: "deleting" }))
    renderPage()
    fireEvent.click(screen.getByDisplayValue("none"))
    fireEvent.click(screen.getByDisplayValue("90"))
    await waitFor(() => expect(estimateKeys().some((k) => k[1] === 90)).toBe(true))
    await waitFor(() => expect(screen.getByText("Database.Cleanup.Run")).toBeTruthy())
    // without VACUUM the space is only freed by a later compaction
    expect(screen.getByTestId("database-estimate").textContent).toContain(
        "Database.Cleanup.EstimateNoVacuum",
    )
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    expect(screen.getByText("Database.Confirm.ModeNone")).toBeTruthy()
    expect(screen.getByRole("alertdialog").textContent).toContain(
        "Database.Cleanup.EstimateNoVacuum",
    )
    expect(screen.getByRole("alertdialog").textContent).not.toContain("Database.Cleanup.Estimate {")
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    expect(screen.queryByTestId("database-confirm-impact")).toBeNull()
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(90, "none"))
})

test("custom days below 30 warn about the charts; invalid input disables the cleanup", async () => {
    renderPage()
    fireEvent.click(screen.getByDisplayValue("custom"))
    const input = screen.getByRole("spinbutton")

    fireEvent.change(input, { target: { value: "7" } })
    // 7-29 days: only the 30-day charts lose data
    expect(screen.getByTestId("database-short-retention").textContent).toBe(
        "Database.Cleanup.ShortRetention",
    )
    fireEvent.change(input, { target: { value: "29" } })
    expect(screen.getByTestId("database-short-retention").textContent).toBe(
        "Database.Cleanup.ShortRetention",
    )
    fireEvent.change(input, { target: { value: "6" } })
    expect(screen.getByTestId("database-short-retention").textContent).toBe(
        "Database.Cleanup.ShortRetentionWeek",
    )
    fireEvent.change(input, { target: { value: "30" } })
    expect(screen.queryByTestId("database-short-retention")).toBeNull()
    fireEvent.change(input, { target: { value: "7" } })
    await waitFor(() => expect(estimateKeys().some((k) => k[1] === 7)).toBe(true))

    fireEvent.change(input, { target: { value: "0" } })
    expect(screen.queryByTestId("database-short-retention")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain("Database.Cleanup.InvalidDays")
    expect((screen.getByText("Database.Cleanup.Run") as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(input, { target: { value: "3651" } })
    expect((screen.getByText("Database.Cleanup.Run") as HTMLButtonElement).disabled).toBe(true)
    expect(estimateKeys().some((k) => k[1] === 0 || k[1] === 3651)).toBe(false)
})

test("nothing to clean disables the button", async () => {
    renderPage()
    fireEvent.click(screen.getByDisplayValue("180"))
    await waitFor(() =>
        expect(screen.getByTestId("database-estimate").textContent).toContain(
            "Database.Cleanup.NothingToClean",
        ),
    )
    expect((screen.getByText("Database.Cleanup.Run") as HTMLButtonElement).disabled).toBe(true)
})

test("insufficient disk space disables VACUUM and the cleanup only deletes", async () => {
    diskFree = 100 * 1024 * 1024
    mocks.start.mockResolvedValue(makeJob({ state: "deleting" }))
    renderPage()
    expect((screen.getByDisplayValue("none") as HTMLInputElement).checked).toBe(true)
    expect((screen.getByDisplayValue("online") as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByTestId("database-vacuum-hint").textContent).toContain(
        "Database.Cleanup.VacuumNoSpace",
    )
    expect(screen.getByTestId("database-estimate").textContent).toContain(
        "Database.Cleanup.EstimateNoVacuum",
    )
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    expect(screen.getByText("Database.Confirm.ModeNone")).toBeTruthy()
    expect(screen.getByRole("alertdialog").textContent).toContain(
        "Database.Cleanup.EstimateNoVacuum",
    )
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(30, "none"))
})

test("a running cleanup shows its progress, polls and blocks another run", () => {
    usage = { data: makeUsage({ job: makeJob({ state: "vacuuming", vacuum: true }) }) }
    renderPage()
    const button = screen.getByText("Database.Cleanup.Vacuuming") as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.queryByTestId("database-estimate")).toBeNull()
    expect(estimateKeys().every((k) => k === null)).toBe(true)
    const opts = mocks.swr.mock.calls.find((c) => c[0] === "/api/v1/database/usage")![2]
    expect(opts.refreshInterval(usage.data)).toBe(2000)
    expect(opts.refreshInterval(makeUsage())).toBe(0)
})

test("a rejected start is reported and the state is refreshed", async () => {
    mocks.start.mockRejectedValue(new Error("a maintenance task is running"))
    renderPage()
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith("Error", {
            description: "a maintenance task is running",
        }),
    )
    expect(usageMutate).toHaveBeenCalled()
})

test("the finished job is announced once and its result stays visible", () => {
    usage = { data: makeUsage({ job: makeJob({ state: "deleting" }) }) }
    const { rerender } = renderPage()
    usage = {
        data: makeUsage({
            job: makeJob({
                state: "succeeded",
                deleted_rows: 900_000,
                freed_size: 200 * 1024 * 1024,
                vacuum_skipped: "insufficient_disk",
                finished_at: "2026-11-28T03:00:00Z",
            }),
        }),
    }
    rerender(
        <MemoryRouter>
            <DatabasePage />
        </MemoryRouter>,
    )
    expect(mocks.success).toHaveBeenCalledWith("Database.Cleanup.Finished")
    const result = screen.getByTestId("database-job-result").textContent
    expect(result).toContain("Database.Result.Succeeded")
    expect(result).toContain("Database.Result.VacuumNoSpace")
    expect(mocks.success).toHaveBeenCalledTimes(1)
})

test("a failed job shows its error and the deleted count", () => {
    usage = {
        data: makeUsage({
            job: makeJob({ state: "failed", deleted_rows: 5000, error: "disk I/O error" }),
        }),
    }
    renderPage()
    const result = screen.getByTestId("database-job-result").textContent
    expect(result).toContain("Database.Result.Failed")
    expect(result).toContain("disk I/O error")
    // loading a page with an old result does not toast
    expect(mocks.error).not.toHaveBeenCalled()
})

function hint(): string {
    return screen.getByTestId("database-vacuum-hint").textContent ?? ""
}

test("the temporary space hint never shows a placeholder", async () => {
    // estimate known, free space known
    const view = renderPage()
    expect(hint()).toContain("Database.Cleanup.VacuumHint {")
    expect(hint()).not.toMatch(/"required":"-"/)
    view.unmount()

    // free space unknown: only the required space, and why the rest is missing
    diskFree = 0
    renderPage()
    expect(hint()).toContain("Database.Cleanup.VacuumHintNoFree")
    expect(hint()).toContain('"required":"400.0 MiB"')
})

test("the hint says the space is being calculated or could not be estimated", () => {
    const base = mocks.swr.getMockImplementation()!
    mocks.swr.mockImplementation((key: unknown) =>
        Array.isArray(key) ? { data: undefined, isLoading: true } : base(key),
    )
    const view = renderPage()
    expect(hint()).toBe("Database.Cleanup.VacuumHintPending")
    view.unmount()

    mocks.swr.mockImplementation((key: unknown) =>
        Array.isArray(key)
            ? { data: undefined, error: new Error("timeout"), isLoading: false }
            : base(key),
    )
    renderPage()
    expect(hint()).toBe("Database.Cleanup.VacuumHintUnknown")
    expect(screen.getByTestId("database-estimate").textContent).toContain("timeout")
})

test("without an estimate to show the hint keeps to the general warning", () => {
    usage = { data: makeUsage({ job: makeJob({ state: "deleting" }) }) }
    const view = renderPage()
    expect(hint()).toBe("Database.Cleanup.VacuumHintBase")
    view.unmount()

    usage = { data: makeUsage() }
    renderPage()
    fireEvent.click(screen.getByDisplayValue("custom"))
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "0" } })
    expect(hint()).toBe("Database.Cleanup.VacuumHintBase")
})

test("raw auth codes are never shown to the user", () => {
    const base = mocks.swr.getMockImplementation()!
    mocks.swr.mockImplementation((key: unknown) =>
        Array.isArray(key)
            ? { data: undefined, error: new Error("ApiErrorUnauthorized"), isLoading: false }
            : base(key),
    )
    renderPage()
    const text = screen.getByTestId("database-estimate").textContent ?? ""
    expect(text).toContain("Database.Error.Unauthorized")
    expect(text).not.toContain("ApiErrorUnauthorized")
})

test("a rejected start shows the friendly text for auth codes", async () => {
    mocks.start.mockRejectedValue(new Error("ApiErrorUnauthorized"))
    renderPage()
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith("Error", {
            description: "Database.Error.Unauthorized",
        }),
    )
})

const longEstimate = {
    size_after: 900 * 1024 * 1024,
    online_vacuum_seconds: 14,
    restart_downtime_seconds: 29,
    recommended_vacuum_mode: "restart",
    recommendation_reason: "long",
}

test("a large database preselects compacting during a restart and explains why", async () => {
    restartAvailable = true
    estimateExtra = longEstimate
    mocks.start.mockResolvedValue(
        makeJob({ state: "deleting", vacuum: true, vacuum_mode: "restart" }),
    )
    renderPage()
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).checked).toBe(true)
    const modes = screen.getByTestId("database-vacuum-mode").textContent ?? ""
    expect(modes).toContain("Database.Mode.Recommended")
    expect(modes).toContain(
        'Database.Mode.OnlineDetail {"duration":"Database.Duration {\\"seconds\\":14}"}',
    )
    expect(modes).toContain(
        'Database.Mode.RestartDetail {"duration":"Database.Duration {\\"seconds\\":29}"}',
    )
    expect(screen.getByTestId("database-vacuum-recommendation").textContent).toContain(
        "Database.Mode.ReasonLong",
    )
    expect(screen.getByTestId("database-estimate").textContent).toContain(
        "Database.Cleanup.EstimateWithSize",
    )

    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    expect(screen.getByTestId("database-confirm-mode").textContent).toContain(
        "Database.Confirm.ModeRestart",
    )
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    expect(screen.getByTestId("database-confirm-impact").textContent).toContain(
        "Database.Confirm.RestartImpact",
    )
    expect(screen.getByText("Database.Confirm.RestartRequirement")).toBeTruthy()
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(30, "restart"))
})

test("the user can still compact now against the recommendation", async () => {
    restartAvailable = true
    estimateExtra = longEstimate
    mocks.start.mockResolvedValue(makeJob({ state: "deleting", vacuum: true }))
    renderPage()
    fireEvent.click(screen.getByDisplayValue("online"))
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    expect(screen.getByTestId("database-confirm-impact").textContent).toContain(
        'Database.Confirm.OnlineImpact {"duration":"Database.Duration',
    )
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(30, "online"))
})

test("without automatic restart the restart option is disabled and the impact is explained", () => {
    restartAvailable = false
    estimateExtra = {
        ...longEstimate,
        recommended_vacuum_mode: "online",
        recommendation_reason: "restart_unavailable",
    }
    renderPage()
    const restart = screen.getByDisplayValue("restart") as HTMLInputElement
    expect(restart.disabled).toBe(true)
    expect((screen.getByDisplayValue("online") as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId("database-vacuum-mode").textContent).toContain(
        "Database.Mode.RestartUnavailable",
    )
    expect(screen.getByTestId("database-vacuum-recommendation").textContent).toContain(
        "Database.Mode.ReasonRestartUnavailable",
    )
})

test("a small database recommends compacting now", () => {
    restartAvailable = true
    estimateExtra = {
        ...longEstimate,
        online_vacuum_seconds: 1,
        recommended_vacuum_mode: "online",
        recommendation_reason: "short",
    }
    renderPage()
    expect((screen.getByDisplayValue("online") as HTMLInputElement).checked).toBe(true)
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).disabled).toBe(false)
    expect(screen.getByTestId("database-vacuum-recommendation").textContent).toContain(
        "Database.Mode.ReasonShort",
    )
})

test("an older dashboard without recommendations offers compacting now, not restarting", () => {
    renderPage()
    expect((screen.getByDisplayValue("online") as HTMLInputElement).checked).toBe(true)
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByTestId("database-vacuum-recommendation")).toBeNull()
    // no duration from such dashboards: the texts leave it out
    expect(screen.getByTestId("database-vacuum-mode").textContent).toContain(
        "Database.Mode.OnlineDetailNoTime",
    )
    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    expect(screen.getByText("Database.Confirm.ModeOnlineNoTime")).toBeTruthy()
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    expect(screen.getByTestId("database-confirm-impact").textContent).toBe(
        "Database.Confirm.OnlineImpactNoTime",
    )
})

test("a running cleanup shows the mode it was started with", () => {
    restartAvailable = true
    usage = {
        data: makeUsage({
            job: makeJob({ state: "deleting", vacuum: true, vacuum_mode: "restart" }),
        }),
    }
    renderPage()
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId("database-vacuum-mode").textContent).not.toContain(
        "Database.DurationUnknown",
    )
})

test("while the dashboard restarts to compact the restart overlay is shown", () => {
    usage = {
        data: makeUsage({
            job: makeJob({ state: "restarting", vacuum: true, vacuum_mode: "restart" }),
        }),
    }
    renderPage()
    expect(screen.getByText("Database.Restart.Title")).toBeTruthy()
    expect((screen.getByText("Database.Cleanup.Restarting") as HTMLButtonElement).disabled).toBe(
        true,
    )
})

test("a compaction done during the restart is reported", () => {
    usage = {
        data: makeUsage({
            job: makeJob({
                state: "succeeded",
                vacuum: true,
                vacuum_mode: "restart",
                deleted_rows: 10,
                freed_size: 100,
                finished_at: "2000-01-01T00:00:00Z",
            }),
        }),
    }
    renderPage()
    expect(screen.getByTestId("database-job-result").textContent).toContain(
        "Database.Result.RestartDone",
    )
    expect(screen.queryByText("Database.Restart.Title")).toBeNull()
})

test("the compaction notice is shown only when the server sets vacuum_recommended", () => {
    renderPage()
    expect(screen.queryByTestId("database-vacuum-recommended")).toBeNull()
    cleanup()
    usage = { data: makeUsage({ vacuum_recommended: false }) }
    renderPage()
    expect(screen.queryByTestId("database-vacuum-recommended")).toBeNull()
})

test("the compaction notice suggests a restart, or an online compaction without one", () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
            free_pages_size: 800 * 1024 * 1024,
        }),
    }
    renderPage()
    const notice = screen.getByTestId("database-vacuum-recommended")
    expect(notice.textContent).toContain('Database.VacuumRecommended.Description {"size":"800')
    expect(notice.textContent).toContain("Database.VacuumRecommended.CompactRestart")
    expect(notice.textContent).toContain("Database.VacuumRecommended.AlsoCleanup")
    cleanup()

    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: false,
        }),
    }
    renderPage()
    expect(screen.getByTestId("database-vacuum-recommended").textContent).toContain(
        "Database.VacuumRecommended.CompactOnline",
    )
    cleanup()

    // without SQLite history the compaction is still offered, without the cleanup hint
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            history_available: false,
        }),
    }
    renderPage()
    const noCleanup = screen.getByTestId("database-vacuum-recommended")
    expect(noCleanup.textContent).not.toContain("Database.VacuumRecommended.AlsoCleanup")
    expect(screen.getByText("Database.VacuumRecommended.Compact")).toBeTruthy()
})

test("the compaction notice is hidden while a cleanup runs", () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            job: makeJob({ state: "deleting", vacuum: true, vacuum_mode: "restart" }),
        }),
    }
    renderPage()
    expect(screen.queryByTestId("database-vacuum-recommended")).toBeNull()
})

test("the notice never enables a cleanup that deletes nothing", async () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
        }),
    }
    vacuumRecommended = true
    restartAvailable = true
    renderPage()
    fireEvent.click(screen.getByDisplayValue("180"))
    await waitFor(() =>
        expect(screen.getByTestId("database-estimate").textContent).toContain(
            "Database.Cleanup.NothingToClean",
        ),
    )
    expect((screen.getByText("Database.Cleanup.Run") as HTMLButtonElement).disabled).toBe(true)
})

test("compacting uses the compaction endpoint, never the cleanup", async () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
        }),
    }
    mocks.compact.mockResolvedValue(
        makeJob({ state: "restarting", vacuum: true, vacuum_mode: "restart", compact_only: true }),
    )
    renderPage()
    fireEvent.click(screen.getByText("Database.VacuumRecommended.Compact"))
    const dialog = screen.getByTestId("database-compact-dialog")
    expect(dialog.textContent).toContain("Database.Compact.NoDeletion")
    expect(dialog.textContent).toContain("Database.Confirm.RestartRequirement")
    expect((dialog.querySelector('input[value="restart"]') as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByText("Database.Compact.Run"))
    await waitFor(() => expect(mocks.compact).toHaveBeenCalledWith("restart"))
    expect(mocks.start).not.toHaveBeenCalled()
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Database.Compact.Started"))
    expect(usageMutate).toHaveBeenCalled()
})

test("without a restart the compaction runs online", async () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: false,
        }),
    }
    mocks.compact.mockResolvedValue(
        makeJob({ state: "vacuuming", vacuum: true, vacuum_mode: "online", compact_only: true }),
    )
    renderPage()
    fireEvent.click(screen.getByText("Database.VacuumRecommended.Compact"))
    const dialog = screen.getByTestId("database-compact-dialog")
    const restart = dialog.querySelector('input[value="restart"]') as HTMLInputElement
    expect(restart.disabled).toBe(true)
    expect(dialog.textContent).toContain("Database.Mode.RestartUnavailable")
    expect((dialog.querySelector('input[value="online"]') as HTMLInputElement).checked).toBe(true)
    expect(dialog.textContent).toContain("Database.Confirm.OnlineImpactNoTime")
    fireEvent.click(screen.getByText("Database.Compact.Run"))
    await waitFor(() => expect(mocks.compact).toHaveBeenCalledWith("online"))
})

test("a rejected compaction is reported", async () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
        }),
    }
    mocks.compact.mockRejectedValue(new Error("a maintenance task is running"))
    renderPage()
    fireEvent.click(screen.getByText("Database.VacuumRecommended.Compact"))
    fireEvent.click(screen.getByText("Database.Compact.Run"))
    await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith("Error", {
            description: "a maintenance task is running",
        }),
    )
    expect(usageMutate).toHaveBeenCalled()
})

test("a running compaction is shown in the usage card, also without SQLite history", () => {
    usage = {
        data: makeUsage({
            history_available: false,
            vacuum_recommended: true,
            compact_available: true,
            job: makeJob({
                state: "vacuuming",
                vacuum: true,
                vacuum_mode: "online",
                compact_only: true,
            }),
        }),
    }
    renderPage()
    expect(screen.getByTestId("database-compact-running")).toBeTruthy()
    expect(screen.queryByTestId("database-vacuum-recommended")).toBeNull()
})

test("a finished compaction is announced as a compaction and its result shown once", () => {
    const running = makeJob({
        state: "vacuuming",
        vacuum: true,
        vacuum_mode: "online",
        compact_only: true,
        started_at: "2026-11-28T03:00:00Z",
    })
    usage = { data: makeUsage({ job: running }) }
    const { rerender } = renderPage()
    usage = {
        data: makeUsage({
            job: {
                ...running,
                state: "succeeded",
                freed_size: 800 * 1024 * 1024,
                finished_at: "2026-11-28T03:00:12Z",
            },
        }),
    }
    rerender(
        <MemoryRouter>
            <DatabasePage />
        </MemoryRouter>,
    )
    expect(mocks.success).toHaveBeenCalledWith("Database.Compact.Finished")
    const results = screen.getAllByTestId("database-job-result")
    expect(results).toHaveLength(1)
    expect(results[0].textContent).toContain("Database.Result.CompactSucceeded")
    expect(results[0].textContent).not.toContain("Database.Result.Succeeded")
})

test("a dashboard without the compaction route keeps the cleanup advice and no button", () => {
    // vacuum_recommended alone: the dashboard predates POST /database/compact
    usage = { data: makeUsage({ vacuum_recommended: true, restart_available: true }) }
    renderPage()
    const notice = screen.getByTestId("database-vacuum-recommended")
    expect(notice.textContent).toContain("Database.VacuumRecommended.Restart")
    expect(notice.textContent).not.toContain("Database.VacuumRecommended.CompactRestart")
    expect(notice.querySelector("button")).toBeNull()
    cleanup()

    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: false,
            restart_available: false,
        }),
    }
    renderPage()
    expect(screen.getByTestId("database-vacuum-recommended").textContent).toContain(
        "Database.VacuumRecommended.Online",
    )
    expect(screen.queryByText("Database.VacuumRecommended.Compact")).toBeNull()
    cleanup()

    usage = { data: makeUsage({ vacuum_recommended: true, history_available: false }) }
    renderPage()
    expect(screen.getByTestId("database-vacuum-recommended").textContent).toContain(
        "Database.VacuumRecommended.NoCleanup",
    )
    expect(screen.queryByText("Database.VacuumRecommended.Compact")).toBeNull()
})

test("a compaction skipped for lack of disk space is not reported as a success", () => {
    const running = makeJob({
        state: "vacuuming",
        vacuum: true,
        vacuum_mode: "online",
        compact_only: true,
        started_at: "2026-11-28T03:00:00Z",
    })
    usage = { data: makeUsage({ job: running }) }
    const { rerender } = renderPage()
    usage = {
        data: makeUsage({
            job: {
                ...running,
                state: "succeeded",
                vacuum_skipped: "insufficient_disk",
                finished_at: "2026-11-28T03:00:01Z",
            },
        }),
    }
    rerender(
        <MemoryRouter>
            <DatabasePage />
        </MemoryRouter>,
    )
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith("Database.Compact.SkippedNoSpace")
    const result = screen.getByTestId("database-job-result")
    expect(result.textContent).toContain("Database.Result.CompactSkippedNoSpace")
    expect(result.textContent).not.toContain("Database.Result.CompactSucceeded")
    expect(result.textContent).not.toContain("Database.Result.VacuumNoSpace")
})

test("a cleanup that skipped its compaction still reports the deletion", () => {
    usage = {
        data: makeUsage({
            job: makeJob({
                state: "succeeded",
                deleted_rows: 10,
                vacuum: true,
                vacuum_skipped: "insufficient_disk",
                finished_at: "2026-11-28T03:00:00Z",
            }),
        }),
    }
    renderPage()
    const result = screen.getByTestId("database-job-result")
    expect(result.textContent).toContain("Database.Result.Succeeded")
    expect(result.textContent).toContain("Database.Result.VacuumNoSpace")
})

const incrementalEstimate = {
    online_vacuum_seconds: 0,
    restart_downtime_seconds: 18,
    recommended_vacuum_mode: "online",
    recommendation_reason: "incremental",
}

test("an incremental database recommends compacting now without a lock or temporary space", async () => {
    restartAvailable = true
    estimateExtra = incrementalEstimate
    requiredSize = 0
    incrementalDb = true
    usage = { data: makeUsage({ incremental_vacuum: true, restart_available: true }) }
    mocks.start.mockResolvedValue(makeJob({ state: "deleting", vacuum: true }))
    renderPage()
    expect((screen.getByDisplayValue("online") as HTMLInputElement).checked).toBe(true)
    const modes = screen.getByTestId("database-vacuum-mode").textContent ?? ""
    expect(modes).toContain("Database.Mode.OnlineDetailIncremental")
    // no "the dashboard stalls" text, and restarting is not the recommendation
    expect(modes).not.toContain("Database.Mode.OnlineDetail ")
    expect(modes).not.toContain("Database.Mode.OnlineDetailNoTime")
    expect(screen.getAllByText("Database.Mode.Recommended")).toHaveLength(1)
    expect(screen.getByDisplayValue("online").closest("label")?.textContent).toContain(
        "Database.Mode.Recommended",
    )
    expect(screen.getByTestId("database-vacuum-recommendation").textContent).toBe(
        "Database.Mode.ReasonIncremental",
    )
    expect(screen.getByTestId("database-vacuum-hint").textContent).toBe(
        "Database.Cleanup.VacuumHintIncremental",
    )

    // restarting still rewrites the whole file: database (300 MiB) + size after (300 MiB)
    fireEvent.click(screen.getByDisplayValue("restart"))
    expect(screen.getByTestId("database-vacuum-hint").textContent).toContain(
        'Database.Cleanup.VacuumHint {"required":"600',
    )
    fireEvent.click(screen.getByDisplayValue("online"))

    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    expect(screen.getByTestId("database-confirm-mode").textContent).toBe(
        "Database.Confirm.ModeOnlineIncremental",
    )
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    expect(screen.getByTestId("database-confirm-impact").textContent).toBe(
        "Database.Confirm.OnlineImpactIncremental",
    )
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(30, "online"))
})

test("an older dashboard without the setting shows no automatic cleanup", () => {
    renderPage()
    expect(screen.queryByTestId("database-auto-cleanup")).toBeNull()
})

test("turning on the automatic cleanup saves only after a confirmation", async () => {
    usage = { data: makeUsage({ auto_retention_days: 0 }) }
    mocks.retention.mockResolvedValue({ retention_days: 30 })
    renderPage()
    expect(screen.getByTestId("database-auto-status").textContent).toBe(
        "Database.AutoCleanup.StatusOff",
    )
    const save = () => screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement
    // nothing changed yet
    expect(save().disabled).toBe(true)

    fireEvent.click(screen.getByRole("switch"))
    const days = screen.getByLabelText("Database.AutoCleanup.Retention") as HTMLInputElement
    expect(days.value).toBe("30")
    expect(save().disabled).toBe(false)
    fireEvent.click(save())
    expect(screen.getByTestId("database-auto-confirm").textContent).toContain(
        'Database.AutoCleanup.ConfirmDescription {"days":30}',
    )
    expect(mocks.retention).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText("Database.AutoCleanup.ConfirmRun"))
    await waitFor(() => expect(mocks.retention).toHaveBeenCalledWith(30))
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Database.AutoCleanup.Saved"))
    expect(usageMutate).toHaveBeenCalled()
})

test("cancelling the confirmation saves nothing", () => {
    usage = { data: makeUsage({ auto_retention_days: 0 }) }
    renderPage()
    fireEvent.click(screen.getByRole("switch"))
    fireEvent.click(screen.getByText("Database.AutoCleanup.Save"))
    fireEvent.click(screen.getByText("Cancel"))
    expect(mocks.retention).not.toHaveBeenCalled()
})

test("turning the automatic cleanup off saves at once with 0", async () => {
    usage = { data: makeUsage({ auto_retention_days: 30 }) }
    mocks.retention.mockResolvedValue({ retention_days: 0 })
    renderPage()
    expect(screen.getByTestId("database-auto-status").textContent).toBe(
        'Database.AutoCleanup.StatusOn {"days":30}',
    )
    expect((screen.getByRole("switch") as HTMLButtonElement).getAttribute("aria-checked")).toBe(
        "true",
    )
    fireEvent.click(screen.getByRole("switch"))
    fireEvent.click(screen.getByText("Database.AutoCleanup.Save"))
    expect(screen.queryByTestId("database-auto-confirm")).toBeNull()
    await waitFor(() => expect(mocks.retention).toHaveBeenCalledWith(0))
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Database.AutoCleanup.Disabled"))
})

test("automatic days outside 7-3650 cannot be saved; below 30 days warn about the charts", () => {
    usage = { data: makeUsage({ auto_retention_days: 0 }) }
    renderPage()
    fireEvent.click(screen.getByRole("switch"))
    const days = screen.getByLabelText("Database.AutoCleanup.Retention")
    const save = () => screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement

    fireEvent.change(days, { target: { value: "6" } })
    expect(save().disabled).toBe(true)
    expect(screen.getByRole("alert").textContent).toBe(
        'Database.Cleanup.InvalidDays {"min":7,"max":3650}',
    )
    fireEvent.change(days, { target: { value: "3651" } })
    expect(save().disabled).toBe(true)

    fireEvent.change(days, { target: { value: "7" } })
    expect(save().disabled).toBe(false)
    expect(screen.getByTestId("database-auto-short-retention").textContent).toBe(
        'Database.AutoCleanup.ShortRetention {"days":7}',
    )
    fireEvent.change(days, { target: { value: "30" } })
    expect(screen.queryByTestId("database-auto-short-retention")).toBeNull()
})

test("an unchanged retention cannot be saved again", () => {
    usage = { data: makeUsage({ auto_retention_days: 90 }) }
    renderPage()
    const days = screen.getByLabelText("Database.AutoCleanup.Retention")
    const save = () => screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement
    expect((days as HTMLInputElement).value).toBe("90")
    expect(save().disabled).toBe(true)
    fireEvent.change(days, { target: { value: "60" } })
    expect(save().disabled).toBe(false)
})

test("a failed save shows the server's message as is", async () => {
    usage = { data: makeUsage({ auto_retention_days: 0 }) }
    mocks.retention.mockRejectedValue(new Error("example localized error"))
    renderPage()
    fireEvent.click(screen.getByRole("switch"))
    fireEvent.click(screen.getByText("Database.AutoCleanup.Save"))
    fireEvent.click(screen.getByText("Database.AutoCleanup.ConfirmRun"))
    await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith("Error", {
            description: "example localized error",
        }),
    )
    expect(mocks.success).not.toHaveBeenCalled()
})

test("without SQLite history the automatic cleanup is shown disabled", () => {
    usage = {
        data: makeUsage({ history_available: false, history_rows: 0, auto_retention_days: 0 }),
    }
    renderPage()
    expect(screen.getByTestId("database-auto-unavailable")).toBeTruthy()
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByTestId("database-cleanup")).toBeNull()
})

test("without SQLite history a saved automatic cleanup is shown as inactive and can only be turned off", async () => {
    usage = {
        data: makeUsage({ history_available: false, history_rows: 0, auto_retention_days: 90 }),
    }
    mocks.retention.mockResolvedValue({ retention_days: 0 })
    renderPage()
    expect(screen.getByTestId("database-auto-unavailable")).toBeTruthy()
    expect(screen.getByTestId("database-auto-status").textContent).toBe(
        'Database.AutoCleanup.StatusInactive {"days":90}',
    )
    const sw = screen.getByRole("switch") as HTMLButtonElement
    expect(sw.getAttribute("aria-checked")).toBe("true")
    expect(sw.disabled).toBe(false)
    // The days cannot be changed, so nothing but turning it off can be saved.
    const days = screen.getByLabelText("Database.AutoCleanup.Retention") as HTMLInputElement
    expect(days.disabled).toBe(true)
    expect((screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(sw)
    fireEvent.click(screen.getByText("Database.AutoCleanup.Save"))
    expect(screen.queryByTestId("database-auto-confirm")).toBeNull()
    await waitFor(() => expect(mocks.retention).toHaveBeenCalledWith(0))
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Database.AutoCleanup.Disabled"))
})

test("without SQLite history switching back on after turning off saves nothing", () => {
    usage = {
        data: makeUsage({ history_available: false, history_rows: 0, auto_retention_days: 90 }),
    }
    renderPage()
    const sw = screen.getByRole("switch")
    fireEvent.click(sw)
    fireEvent.click(sw)
    const save = screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(mocks.retention).not.toHaveBeenCalled()
})

function rerenderPage(view: ReturnType<typeof renderPage>) {
    view.rerender(
        <MemoryRouter>
            <DatabasePage />
        </MemoryRouter>,
    )
}

test("a non-zero draft cannot be saved once the history leaves SQLite; turning off still can", async () => {
    usage = { data: makeUsage({ auto_retention_days: 90 }) }
    mocks.retention.mockResolvedValue({ retention_days: 0 })
    const view = renderPage()
    fireEvent.change(screen.getByLabelText("Database.AutoCleanup.Retention"), {
        target: { value: "120" },
    })
    const save = () => screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement
    expect(save().disabled).toBe(false)

    // A refresh reports that the history is no longer stored in SQLite.
    usage = {
        data: makeUsage({ history_available: false, history_rows: 0, auto_retention_days: 90 }),
    }
    rerenderPage(view)
    expect(screen.getByTestId("database-auto-status").textContent).toBe(
        'Database.AutoCleanup.StatusInactive {"days":90}',
    )
    expect(save().disabled).toBe(true)
    fireEvent.click(save())
    expect(screen.queryByTestId("database-auto-confirm")).toBeNull()
    expect(mocks.retention).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("switch"))
    expect(save().disabled).toBe(false)
    fireEvent.click(save())
    await waitFor(() => expect(mocks.retention).toHaveBeenCalledWith(0))
    expect(mocks.retention).toHaveBeenCalledTimes(1)
})

test("an open confirmation for a non-zero retention closes when the history leaves SQLite", () => {
    usage = { data: makeUsage({ auto_retention_days: 90 }) }
    const view = renderPage()
    fireEvent.change(screen.getByLabelText("Database.AutoCleanup.Retention"), {
        target: { value: "120" },
    })
    fireEvent.click(screen.getByText("Database.AutoCleanup.Save"))
    expect(screen.getByTestId("database-auto-confirm")).toBeTruthy()

    usage = {
        data: makeUsage({ history_available: false, history_rows: 0, auto_retention_days: 90 }),
    }
    rerenderPage(view)
    expect(screen.queryByTestId("database-auto-confirm")).toBeNull()
    expect(screen.queryByText("Database.AutoCleanup.ConfirmRun")).toBeNull()
    expect(mocks.retention).not.toHaveBeenCalled()
})

test("a draft turned on from off cannot be saved once the history leaves SQLite", () => {
    usage = { data: makeUsage({ auto_retention_days: 0 }) }
    const view = renderPage()
    fireEvent.click(screen.getByRole("switch"))
    fireEvent.click(screen.getByText("Database.AutoCleanup.Save"))
    expect(screen.getByTestId("database-auto-confirm")).toBeTruthy()

    usage = {
        data: makeUsage({ history_available: false, history_rows: 0, auto_retention_days: 0 }),
    }
    rerenderPage(view)
    expect(screen.queryByTestId("database-auto-confirm")).toBeNull()
    expect((screen.getByText("Database.AutoCleanup.Save") as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.retention).not.toHaveBeenCalled()
})

test("a manual result and a separate automatic result are shown apart", () => {
    usage = {
        data: makeUsage({
            auto_retention_days: 30,
            job: makeJob({
                state: "succeeded",
                retention_days: 30,
                vacuum: true,
                vacuum_mode: "online",
                deleted_rows: 4000,
                freed_size: 1024 * 1024,
                trigger: "manual",
                started_at: "2026-05-01T10:00:00Z",
                finished_at: "2026-05-01T10:01:00Z",
            }),
            auto_job: makeJob({
                state: "failed",
                retention_days: 30,
                vacuum_mode: "none",
                vacuum_skipped: "not_requested",
                deleted_rows: 12,
                trigger: "auto",
                started_at: "2026-05-02T03:00:00Z",
                finished_at: "2026-05-02T03:00:05Z",
                error: "deleted 12 rows, but the cleanup failed; see the dashboard log for details",
            }),
        }),
    }
    renderPage()
    const results = screen.getAllByTestId("database-job-result").map((r) => r.textContent ?? "")
    expect(results).toHaveLength(2)
    expect(
        within(screen.getByTestId("database-cleanup")).getByTestId("database-job-result")
            .textContent,
    ).toContain("Database.Result.Succeeded")
    expect(
        within(screen.getByTestId("database-auto-cleanup")).getByTestId("database-job-result")
            .textContent,
    ).toContain("Database.Result.AutoFailed")
})

test("an idle auto_job without a trigger shows no automatic result and keeps the manual one", () => {
    usage = {
        data: makeUsage({
            auto_retention_days: 30,
            job: makeJob({
                state: "succeeded",
                retention_days: 30,
                deleted_rows: 10,
                trigger: "manual",
                started_at: "2026-05-01T10:00:00Z",
            }),
            auto_job: makeJob(),
        }),
    }
    renderPage()
    expect(
        within(screen.getByTestId("database-auto-cleanup")).queryByTestId("database-job-result"),
    ).toBeNull()
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
    expect(screen.queryByTestId("database-auto-blocking")).toBeNull()
    expect(
        within(screen.getByTestId("database-cleanup")).getByTestId("database-job-result"),
    ).toBeTruthy()
})

test("a running separate automatic cleanup blocks the manual cleanup", () => {
    usage = {
        data: makeUsage({
            auto_retention_days: 30,
            job: makeJob({ state: "succeeded", compact_only: true, freed_size: 2048 }),
            auto_job: makeJob({
                state: "deleting",
                trigger: "auto",
                deleted_rows: 3000,
                started_at: "2026-05-02T03:00:00Z",
            }),
        }),
    }
    renderPage()
    expect(screen.getByTestId("database-auto-blocking")).toBeTruthy()
    expect(screen.getByTestId("database-auto-running").textContent).toContain("3,000")
    expect((screen.getByText("Database.Cleanup.Run") as HTMLButtonElement).disabled).toBe(true)
})

test("a running automatic cleanup is shown and blocks the manual one", () => {
    usage = {
        data: makeUsage({
            auto_retention_days: 30,
            job: makeJob({
                state: "deleting",
                trigger: "auto",
                retention_days: 30,
                vacuum_mode: "none",
                vacuum_skipped: "not_requested",
                deleted_rows: 25000,
                started_at: "2026-01-01T03:00:00Z",
            }),
        }),
    }
    renderPage()
    expect(screen.getByTestId("database-auto-running").textContent).toBe(
        'Database.AutoCleanup.Running {"rows":"25,000"}',
    )
    expect(screen.getByTestId("database-auto-blocking")).toBeTruthy()
    // the manual form keeps its own mode instead of the automatic job's "none"
    expect((screen.getByDisplayValue("none") as HTMLInputElement).checked).toBe(false)
    expect((screen.getByText("Database.Cleanup.Deleting") as HTMLButtonElement).disabled).toBe(true)
})

test("the last automatic cleanup is reported in its own card, not as a manual one", () => {
    usage = {
        data: makeUsage({
            auto_retention_days: 30,
            job: makeJob({
                state: "succeeded",
                trigger: "auto",
                retention_days: 30,
                vacuum_mode: "none",
                vacuum_skipped: "not_requested",
                deleted_rows: 1200,
                started_at: "2026-01-01T03:00:00Z",
                finished_at: "2026-01-01T03:05:00Z",
            }),
        }),
    }
    renderPage()
    const result = screen.getByTestId("database-job-result")
    expect(screen.getByTestId("database-auto-cleanup").contains(result)).toBe(true)
    expect(result.textContent).toContain('Database.Result.AutoSucceeded {"rows":"1,200"}')
    expect(result.textContent).toContain("Database.Result.AutoNoCompaction")
    expect(result.textContent).not.toContain("Database.Result.VacuumNotRequested")
    expect(screen.queryByTestId("database-auto-running")).toBeNull()
})

test("low disk space on an incremental database blocks restarting but keeps the online reclaim", async () => {
    restartAvailable = true
    estimateExtra = { ...incrementalEstimate, size_after: 200 * 1024 * 1024 }
    requiredSize = 0
    incrementalDb = true
    // enough for nothing but the in-place reclaim: a restart needs 300 + 200 MiB
    diskFree = 100 * 1024 * 1024
    usage = { data: makeUsage({ incremental_vacuum: true, restart_available: true }) }
    mocks.start.mockResolvedValue(makeJob({ state: "deleting", vacuum: true }))
    renderPage()
    const online = screen.getByDisplayValue("online") as HTMLInputElement
    const restart = screen.getByDisplayValue("restart") as HTMLInputElement
    expect(online.disabled).toBe(false)
    expect(online.checked).toBe(true)
    expect(restart.disabled).toBe(true)
    expect(restart.closest("label")?.textContent).toContain(
        'Database.Mode.RestartNoSpace {"required":"500',
    )
    expect(screen.getByTestId("database-vacuum-hint").textContent).toBe(
        "Database.Cleanup.VacuumHintIncremental",
    )
    // picking the disabled restart has no effect
    fireEvent.click(restart)
    expect(online.checked).toBe(true)

    fireEvent.click(screen.getByText("Database.Cleanup.Run"))
    fireEvent.click(screen.getByText("Database.Confirm.Next"))
    fireEvent.click(screen.getByText("Database.Confirm.Run"))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(30, "online"))
})

test("a restart recommendation falls back to the online reclaim when the disk is too small for it", () => {
    restartAvailable = true
    estimateExtra = {
        ...incrementalEstimate,
        recommended_vacuum_mode: "restart",
        recommendation_reason: "long",
    }
    requiredSize = 0
    incrementalDb = true
    diskFree = 100 * 1024 * 1024
    renderPage()
    expect((screen.getByDisplayValue("online") as HTMLInputElement).checked).toBe(true)
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).disabled).toBe(true)
})

test("low disk space on a non-incremental database still blocks both compactions", () => {
    restartAvailable = true
    estimateExtra = { recommended_vacuum_mode: "restart", recommendation_reason: "long" }
    diskFree = 100 * 1024 * 1024
    renderPage()
    expect((screen.getByDisplayValue("online") as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByDisplayValue("restart") as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByDisplayValue("none") as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId("database-vacuum-hint").textContent).toContain(
        "Database.Cleanup.VacuumNoSpace",
    )
    // the shared notice explains it; the restart option keeps its usual text
    expect(screen.getByTestId("database-vacuum-mode").textContent).not.toContain(
        "Database.Mode.RestartNoSpace",
    )
})

test("a measured full disk disables the compaction button and explains the required space", () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
            disk_free_known: true,
            disk_free: 0,
        }),
    }
    renderPage()
    expect(
        screen.getByRole<HTMLButtonElement>("button", {
            name: "Database.VacuumRecommended.Compact",
        }).disabled,
    ).toBe(true)
    const notice = screen.getByTestId("database-vacuum-recommended")
    expect(notice.textContent).toContain('Database.Compact.NoSpace {"required":')
    expect(notice.textContent).toMatch(/"free":"0\s*B/)
    expect(notice.textContent).not.toContain("Database.VacuumRecommended.CompactRestart")
    expect(mocks.compact).not.toHaveBeenCalled()
})

test.each([
    { label: "unknown disk space", disk: { disk_free: 0, disk_free_known: false } },
    { label: "an old dashboard without disk_free_known", disk: { disk_free: 0 } },
])("$label keeps compaction available", ({ disk }) => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
            ...disk,
        }),
    }
    renderPage()
    const open = screen.getByRole<HTMLButtonElement>("button", {
        name: "Database.VacuumRecommended.Compact",
    })
    expect(open.disabled).toBe(false)
    expect(screen.getByTestId("database-usage").textContent).toContain("Database.Unknown")
    fireEvent.click(open)
    expect(
        screen.getByRole<HTMLInputElement>("radio", { name: /^Database.Mode.restart/ }).disabled,
    ).toBe(false)
    expect(screen.queryByText(/^Database.Compact.NoSpace/)).toBeNull()
})

test("incremental online compaction remains available when a full restart compaction will not fit", () => {
    usage = {
        data: makeUsage({
            vacuum_recommended: true,
            compact_available: true,
            restart_available: true,
            incremental_vacuum: true,
            disk_free_known: true,
            disk_free: 0,
        }),
    }
    renderPage()
    fireEvent.click(screen.getByRole("button", { name: "Database.VacuumRecommended.Compact" }))
    const online = screen.getByRole<HTMLInputElement>("radio", { name: /^Database.Mode.online/ })
    const restart = screen.getByRole<HTMLInputElement>("radio", { name: /^Database.Mode.restart/ })
    expect(online.checked).toBe(true)
    expect(online.disabled).toBe(false)
    expect(restart.disabled).toBe(true)
    expect(restart.labels?.[0].textContent).toContain('Database.Compact.NoSpace {"required":')
    expect(online.labels?.[0].textContent).toContain("Database.Compact.Incremental")
})

test("the open compaction dialog prevents submission when available space drops", () => {
    const initial = makeUsage({
        vacuum_recommended: true,
        compact_available: true,
        restart_available: true,
        disk_free_known: true,
    })
    usage = { data: initial }
    const { rerender } = renderPage()
    fireEvent.click(screen.getByRole("button", { name: "Database.VacuumRecommended.Compact" }))
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Database.Compact.Run" })
    expect(submit.disabled).toBe(false)

    usage = { data: { ...initial, disk_free: 0 } }
    rerender(
        <MemoryRouter>
            <DatabasePage />
        </MemoryRouter>,
    )
    expect(submit.disabled).toBe(true)
    const restart = screen.getByRole<HTMLInputElement>("radio", { name: /^Database.Mode.restart/ })
    expect(restart.disabled).toBe(true)
    expect(restart.labels?.[0].textContent).toContain('Database.Compact.NoSpace {"required":')
    fireEvent.click(submit)
    expect(mocks.compact).not.toHaveBeenCalled()
})
