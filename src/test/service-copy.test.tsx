import { ServiceCard } from "@/components/service"
import type { ModelService } from "@/types"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

const api = vi.hoisted(() => ({ createService: vi.fn(), updateService: vi.fn() }))
vi.mock("@/api/service", () => api)
vi.mock("@/hooks/useServer", () => ({
    useServer: () => ({
        servers: [{ id: 5, name: "edge" }],
        serverGroups: [{ group: { id: 7, name: "west" }, servers: [5] }],
    }),
}))
vi.mock("@/hooks/useNotfication", () => ({ useNotification: () => ({ notifierGroup: [] }) }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("sonner", () => ({ toast: vi.fn() }))

const source: ModelService = {
    id: 31,
    created_at: "created",
    updated_at: "updated",
    name: "Probe",
    target: "example.invalid:80",
    type: 2,
    display_index: 3,
    cover: 1,
    skip_servers: { "5": true },
    server_group_ids: [7],
    duration: 60,
    enable_trigger_task: true,
    fail_trigger_tasks: [4],
    recover_trigger_tasks: [3],
    notify: false,
    hide_for_guest: true,
    notification_group_id: 0,
    latency_notify: true,
    min_latency: 1.5,
    max_latency: 100.25,
}
afterEach(() => {
    cleanup()
    vi.resetAllMocks()
})
test("copy pre-fills dynamic groups and creates an independent service, edit still patches the original", async () => {
    const mutate = vi.fn()
    render(<ServiceCard data={source} mutate={mutate} />)
    fireEvent.click(screen.getByRole("button", { name: "CopyService" }))
    const dialog = within(screen.getByRole("dialog"))
    expect(dialog.getByText("west")).toBeTruthy()
    expect(dialog.getByDisplayValue("Probe")).toBeTruthy()
    fireEvent.change(dialog.getByDisplayValue("Probe"), { target: { value: "Second probe" } })
    fireEvent.change(dialog.getByDisplayValue("example.invalid:80"), {
        target: { value: "example.invalid:443" },
    })
    fireEvent.click(dialog.getByText("Submit"))
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    expect(api.createService).toHaveBeenCalledTimes(1)
    const { id, created_at: _createdAt, updated_at: _updatedAt, ...settings } = source
    expect(api.createService.mock.calls[0][0]).toEqual({
        ...settings,
        name: "Second probe",
        target: "example.invalid:443",
    })
    expect(api.updateService).not.toHaveBeenCalled()
    expect(source.name).toBe("Probe")
    fireEvent.click(screen.getByRole("button", { name: "EditService" }))
    expect(screen.getByDisplayValue("Probe")).toBeTruthy()
    fireEvent.click(screen.getByText("Submit"))
    await waitFor(() => expect(api.updateService).toHaveBeenCalledWith(id, settings))
    expect(api.createService).toHaveBeenCalledTimes(1)
})
test("a cancelled copy resets to the refreshed source and never writes", () => {
    const mutate = vi.fn()
    const { rerender } = render(<ServiceCard data={source} mutate={mutate} />)
    fireEvent.click(screen.getByRole("button", { name: "CopyService" }))
    fireEvent.change(screen.getByDisplayValue("Probe"), { target: { value: "abandoned" } })
    fireEvent.click(screen.getByText("Close", { selector: "button" }))
    rerender(
        <ServiceCard
            data={{ ...source, name: "Latest", cover: 0, server_group_ids: undefined }}
            mutate={mutate}
        />,
    )
    fireEvent.click(screen.getByRole("button", { name: "CopyService" }))
    expect(screen.getByDisplayValue("Latest")).toBeTruthy()
    expect(screen.queryByText("ServiceGroups")).toBeNull()
    expect(api.createService).not.toHaveBeenCalled()
    expect(api.updateService).not.toHaveBeenCalled()
})
