import { ForceUpdateMenu } from "@/components/force-update-menu"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const { toast } = vi.hoisted(() => ({
    toast: Object.assign(vi.fn(), { loading: vi.fn(() => "progress"), dismiss: vi.fn() }),
}))
vi.mock("sonner", () => ({ toast }))

vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))

const fetchMock = vi.fn()

beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

function respondWith(data: unknown) {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data })))
}

const trigger = () => screen.getByRole("button", { name: "AgentUpdate.Title" })

async function choose(label: string) {
    fireEvent.keyDown(trigger(), { key: "Enter" })
    const item = await screen.findByText(label)
    await act(async () => {
        fireEvent.click(item)
    })
}

test.each([
    ["AgentUpdate.ByAgent", "server", "AgentUpdate.Dispatched"],
    ["AgentUpdate.ByDashboard", "dashboard", "AgentUpdate.Installed"],
])("%s requests the %s endpoint for the selected servers", async (label, path, result) => {
    respondWith({ success: [3, 5] })
    render(<ForceUpdateMenu serverIds={[3, 5]} />)
    await choose(label)

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`/api/v1/force-update/${path}`)
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual([3, 5])
    expect(toast).toHaveBeenCalledWith(
        "Done",
        expect.objectContaining({ description: `Results.ForceUpdate ${result} [3,5]` }),
    )
})

test("reports background deliveries and the reason of every failure", async () => {
    respondWith({
        success: [1],
        pending: [2],
        delivery_id: "delivery",
        failure: [3],
        offline: [4],
        errors: { 3: "agent refused the update" },
    })
    render(<ForceUpdateMenu serverIds={[1, 2, 3, 4]} />)
    await choose("AgentUpdate.ByDashboard")

    expect(toast.mock.calls[0][0]).toBe("AgentUpdate.Pending")
    expect(toast.mock.calls[0][1].action.label).toBe("AgentUpdate.CheckStatus")
    expect(toast.mock.calls[0][1].description).toBe(
        "Results.ForceUpdate AgentUpdate.Installed [1] AgentUpdate.Pending [2] Failure [3] Offline [4]\n" +
            "#3: agent refused the update",
    )
})

test("blocks a second update while the first one is running", async () => {
    let respond!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (respond = resolve)))
    render(<ForceUpdateMenu serverIds={[1]} />)
    await choose("AgentUpdate.ByDashboard")

    expect(toast.loading).toHaveBeenCalledWith("AgentUpdate.Delivering")
    expect(toast.dismiss).not.toHaveBeenCalled()
    await waitFor(() =>
        expect(
            screen.getByRole<HTMLButtonElement>("button", {
                name: "AgentUpdate.Title",
                hidden: true,
            }).disabled,
        ).toBe(true),
    )

    await act(async () => respond(new Response(JSON.stringify({ success: false, error: "no" }))))
    expect(toast.dismiss).toHaveBeenCalledWith("progress")
    expect(toast).toHaveBeenCalledWith("Error", { description: "Results.UnExpectedError" })
    expect((trigger() as HTMLButtonElement).disabled).toBe(false)
})

test("asks for a selection instead of opening the menu", () => {
    render(<ForceUpdateMenu serverIds={[]} />)
    fireEvent.keyDown(trigger(), { key: "Enter" })
    expect(toast).toHaveBeenCalledWith("Error", { description: "Results.SelectAtLeastOneServer" })
    expect(screen.queryByText("AgentUpdate.ByDashboard")).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
})

test.each([404, 405, 200, 204])(
    "an unsupported dashboard (%s) never triggers an agent download",
    async (status) => {
        fetchMock.mockResolvedValueOnce(
            new Response(status === 204 ? null : "<html></html>", { status }),
        )
        render(<ForceUpdateMenu serverIds={[1]} />)
        await choose("AgentUpdate.ByDashboard")
        expect(fetchMock).toHaveBeenCalledOnce()
        expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/force-update/dashboard")
        expect(toast).toHaveBeenCalledWith("Error", { description: "AgentUpdate.Unsupported" })
        expect(toast.dismiss).toHaveBeenCalledWith("progress")
    },
)

test("looks up pending results without dispatching another update, even after a network error", async () => {
    respondWith({ pending: [1, 2, 3], delivery_id: "delivery" })
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    respondWith({ success: [1], pending: [2, 3], delivery_id: "delivery" })
    respondWith({
        success: [1, 2],
        failure: [3],
        errors: { 3: "agent refused the update: disable_auto_update is set on the agent" },
    })
    render(<ForceUpdateMenu serverIds={[1, 2, 3]} />)
    await choose("AgentUpdate.ByDashboard")
    const check = async () => {
        const { action, duration } = toast.mock.lastCall![1]
        expect(action.label).toBe("AgentUpdate.CheckStatus")
        expect(duration).toBe(Infinity)
        await act(async () => {
            await action.onClick()
        })
    }
    await check()
    expect(toast.mock.lastCall![1].description).toBe("AgentUpdate.StatusUnavailable")
    await check()
    expect(toast.mock.lastCall![1].description).toContain("AgentUpdate.Pending [2,3]")
    await check()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    for (const [path, init] of fetchMock.mock.calls.slice(1)) {
        expect(path).toBe("/api/v1/force-update/dashboard/delivery")
        expect(init.method).toBe("GET")
        expect(init.body).toBeUndefined()
    }
    expect(toast.mock.lastCall![1].description).toBe(
        "Results.ForceUpdate AgentUpdate.Installed [1,2] Failure [3]\n#3: AgentUpdate.AutoDisabled",
    )
    expect(toast.mock.lastCall![1].action).toBeUndefined()
})

test("localizes all three local Agent refusal reasons", async () => {
    respondWith({
        failure: [1, 2, 3],
        errors: {
            1: "agent refused the update: disable_auto_update is set on the agent",
            2: "agent refused the update: disable_command_execute is set on the agent",
            3: "agent refused the update: disable_force_update is set on the agent",
        },
    })
    render(<ForceUpdateMenu serverIds={[1, 2, 3]} />)
    await choose("AgentUpdate.ByDashboard")
    expect(toast.mock.calls[0][1].description).toBe(
        "Results.ForceUpdate Failure [1,2,3]\n#1: AgentUpdate.AutoDisabled\n#2: AgentUpdate.CommandsDisabled\n#3: AgentUpdate.ForceDisabled",
    )
})
