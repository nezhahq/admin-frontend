import { DockerAlert } from "@/components/docker-alert"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, expect, test, vi } from "vitest"

const create = vi.hoisted(() => vi.fn())
vi.mock("@/api/alert-rule", () => ({ createAlertRule: create }))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ profile: { role: 0 } }) }))
vi.mock("@/hooks/useServer", () => ({ useServer: () => ({ servers: [{ id: 7, name: "north" }, { id: 8, name: "south" }] }) }))
vi.mock("@/hooks/useNotfication", () => ({ useNotification: () => ({ notifierGroup: [{ group: { id: 1, name: "group" } }] }) }))
vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({ t: (k: string) => k }) }))
vi.mock("@/components/ui/select", () => ({
    Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) =>
        <select value={value} onChange={e => onValueChange(e.target.value)}>{children}</select>,
    SelectItem: "option", SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
    SelectTrigger: () => null, SelectValue: () => null,
}))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); create.mockReset() })

const select = (i: number, value: string) => fireEvent.change(screen.getAllByRole("combobox")[i], { target: { value } })
function openPicker(fetch: unknown) {
    vi.stubGlobal("fetch", fetch)
    render(<DockerAlert mutate={vi.fn()} />)
    fireEvent.click(screen.getByText("Docker.alert"))
    select(0, "7")
}

test("switching hosts cancels a pending picker and denial discards options", async () => {
    let release!: (v: Response) => void
    const page = (name: string) => new Response(JSON.stringify({success: true, data: {
        q: "ready", c: [{ i: "same", n: name, g: "repo" }],
    }}))
    const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
        .mockResolvedValueOnce(page("new-target")).mockResolvedValueOnce(new Response("", {status: 403}))
    openPicker(fetch)
    select(3, "one")
    select(0, "8")
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
    await screen.findByText("new-target · repo")
    await act(async () => { release(page("late-target")) })
    expect(screen.queryByText("late-target · repo")).toBeNull()
    await act(async () => { select(0, "7") })
    expect(screen.queryByText("new-target · repo")).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)
})

test.each(["all", "specific"])("server-wide or exact name selection (%s)", async mode => {
    const specific = mode !== "all"
    const fetch = vi.fn(async () => new Response(JSON.stringify({ success: true, data: {
        q: "ready", c: [{ n: "api", g: "api:1", i: "temporary" }, { n: "db", g: "db:2" }],
    } })))
    openPicker(fetch)
    select(1,"1")
    fireEvent.change(document.querySelector("input[name=name]")!, { target: { value: "Test" } })
    expect(fetch).not.toHaveBeenCalled()
    if (specific) {
        select(3, "one")
        await screen.findByText("api · api:1")
        const hidden = vi.spyOn(document, "hidden", "get")
        hidden.mockReturnValue(true)
        fireEvent(document, new Event("visibilitychange"))
        expect(screen.queryByText("api · api:1")).toBeNull()
        hidden.mockReturnValue(false)
        fireEvent(document, new Event("visibilitychange"))
        await screen.findByText("api · api:1")
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls[0]).toContain("/api/v1/server/7/containers")
        fireEvent.change(screen.getByLabelText("Docker.containerFilter"), { target: { value: "AP" } })
        expect(screen.queryByText("db · db:2")).toBeNull()
        fireEvent.click(screen.getByText("api · api:1"))
    }
    fireEvent.click(screen.getByText("Docker.save"))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0][0].rules[0]).toEqual({ type: "docker", cover: 1, duration: 60, ignore: { "7": true },
        docker: specific ? { kind: "stopped", name: "api", image: "" } : { kind: "stopped" } })
})
