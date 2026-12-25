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
    ["AgentUpdate.ByAgent", "agent"],
    ["AgentUpdate.ByDashboard", "dashboard"],
])("%s requests the %s mode for the selected servers", async (label, mode) => {
    respondWith({ success: [3, 5] })
    render(<ForceUpdateMenu serverIds={[3, 5]} />)
    await choose(label)

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`/api/v1/force-update/server?mode=${mode}`)
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual([3, 5])
    expect(toast).toHaveBeenCalledWith(
        "Done",
        expect.objectContaining({ description: "Results.ForceUpdate Success [3,5]" }),
    )
})

test("reports background deliveries and the reason of every failure", async () => {
    respondWith({
        success: [1],
        pending: [2],
        failure: [3],
        offline: [4],
        errors: { 3: "agent refused the update" },
    })
    render(<ForceUpdateMenu serverIds={[1, 2, 3, 4]} />)
    await choose("AgentUpdate.ByDashboard")

    expect(toast.mock.calls[0][1].description).toBe(
        "Results.ForceUpdate Success [1] AgentUpdate.Pending [2] Failure [3] Offline [4]\n" +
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
