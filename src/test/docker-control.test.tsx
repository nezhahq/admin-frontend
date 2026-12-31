import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Controls } from "@/components/docker-control"
import Containers from "@/routes/containers"
import type { NodeView } from "@/hooks/useDockerFleet"

const fetcher = vi.fn()
const request = vi.fn(async (path, init) => new Response(JSON.stringify({
    success: true, data: await fetcher(init.method, path, JSON.parse(init.body), init.signal),
})))
const fleet = vi.hoisted(() => ({ nodes: [] as NodeView[], refresh: vi.fn() }))
vi.mock("@/hooks/useDockerFleet", async importOriginal => ({
    ...await importOriginal<typeof import("@/hooks/useDockerFleet")>(),
    useDockerFleet: () => fleet,
}))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ profile: { id: 1, role: 0 } }) }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string, args?: { replicas?: number }) => args?.replicas ? key + " " + args.replicas : key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
const host: NodeView = { id: 1, name: "node", manage: true, updated_at: 1, status: "ready", containers: [] }
const row = { name: "web", id: "123", image: "image", state: "running" }
const preview = { code: "preview", token: "one-use" }
const button = (key: string) => screen.getByRole("button", { name: "Docker.op." + key })
beforeEach(() => {
    vi.stubGlobal("location", { protocol: "http:", hostname: "127.0.0.1" })
    vi.stubGlobal("fetch", request)
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    request.mockClear()
    fetcher.mockReset()
})

test("management requires a positive capability and edits degrade independently of lifecycle controls", () => {
    const view = render(<Controls host={{ ...host, manage: undefined }} row={row}>info</Controls>)
    expect(screen.queryByRole("button")).toBeNull()
    const ports = [{ IP: "127.0.0.1", PublicPort: 8123, PrivatePort: 80, Type: "tcp" }]
    const sample = { ...row, compose: false, ports, network_mode: "bridge" }
    const show = (change: Partial<typeof sample> & {health?: string}) =>
        view.rerender(<Controls host={host} row={{...sample, ...change}}>info</Controls>)
    const edit = (key: string) => screen.getByRole("button", {name: new RegExp(key)})
    for (const network_mode of ["host", "container:other"]) {
        show({ network_mode })
        expect(button("restart").hasAttribute("disabled")).toBe(false)
        expect(edit("Docker.bindings").hasAttribute("disabled")).toBe(true)
    }
    show({ health: "starting" })
    expect(button("restart").hasAttribute("disabled")).toBe(false)
    expect(edit("Docker.op.policy").hasAttribute("disabled")).toBe(true)
    show({ network_mode: "project_network" })
    expect(edit("Docker.bindings").hasAttribute("disabled")).toBe(true)
    expect(edit("Docker.op.policy").hasAttribute("disabled")).toBe(false)
    show({ health: "healthy" })
    expect(edit("Docker.bindings").hasAttribute("disabled")).toBe(false)
    show({ ports: [...ports, { ...ports[0], Type: "udp" }] })
    expect(edit("Docker.bindings").hasAttribute("disabled")).toBe(true)
    vi.stubGlobal("location", { protocol: "http:", hostname: "remote.invalid" })
    show({ compose: true })
    expect(button("compose").hasAttribute("disabled")).toBe(true)
    expect(screen.queryByText("Docker.op.policy")).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
})

test.each([
    [undefined, "refused"], ["compose_labels", "compose_labels"], ["compose_path", "compose_path"],
    ["compose_path: /private/file.yml", "refused"],
])("refused edit (%s) explains the result without enabling confirmation", async (reason, expected) => {
    fetcher.mockResolvedValueOnce({ code: "refused", reason, token: preview.token })
    render(<Controls host={host} row={{...row, compose:true}}>info</Controls>)
    await act(async () => { fireEvent.click(button("compose")) })
    expect(screen.getByRole("status").textContent).toBe("Docker.op." + expected)
    expect(screen.queryByText("Docker.op.applyYaml")).toBeNull()
    fireEvent.click(button("back"))
    expect(button("stop").hasAttribute("disabled")).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
})

const source = { code: "source", compose: true, files: ["compose.yml"], replicas: 1, revision: "a".repeat(64), yaml: "# comment\r\nservices: {}\r\n" }
const click = (key: string) => act(async () => { fireEvent.click(button(key)) })
test.each([
    { state: "exited" }, { state: "paused", network_mode: "host" }, { state: "running", health: "unhealthy" },
])("Compose source opens independently of replica state ($state)", async change => {
    fetcher.mockResolvedValueOnce(source)
    render(<Controls host={host} row={{...row, ...change, compose: true}}>info</Controls>)
    await click("compose")
    expect(screen.getByRole("textbox").hasAttribute("readonly")).toBe(false)
    expect(screen.queryByRole("combobox")).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
})

test("selects one host port and previews all matching addresses", async () => {
    const first = { IP: "0.0.0.0", PublicPort: 8080, PrivatePort: 80, Type: "tcp" }
    const other = { ...first, PublicPort: 8443, PrivatePort: 443 }
    const sample = { ...row, compose: false, network_mode: "bridge", ports: [first, other, { ...other, IP: "::" }] }
    render(<Controls host={host} row={sample}>info</Controls>)
    fireEvent.click(screen.getByRole("button", {name: /Docker.bindings/}))
    expect(screen.getAllByRole("option")).toHaveLength(2)
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "8443" } })
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "9443" } })
    fetcher.mockResolvedValueOnce({ ...preview, before: "8443", after: "9443" }).mockResolvedValueOnce({ code: "done" })
    await click("plan")
    expect(screen.getByText("0.0.0.0:9443, [::]:9443 → 443/tcp")).toBeTruthy()
    await click("applyPort")
    expect(fetcher.mock.calls[1][2]).toMatchObject({ action: "port", old: 8443, value: "9443", token: preview.token })
})

test("Compose reads files by index, protects unsaved edits and applies only the validated draft", async () => {
    const files = ["compose.yml", "override.yml"]
    const override = { ...source, files, revision: "b".repeat(64) }
    fetcher.mockResolvedValueOnce({ ...source, files }).mockResolvedValueOnce(override)
        .mockResolvedValueOnce({ ...preview, compose: true, replicas: 3 }).mockResolvedValueOnce({ code: "done" })
    render(<Controls host={host} row={{...row, compose:true}}>info</Controls>)
    expect(request).not.toHaveBeenCalled()
    await click("compose")
    expect(request.mock.calls[0][1]).toMatchObject({ cache: "no-store", redirect: "error", headers: { "X-Nezha-User": "1" } })
    const box = screen.getByRole("textbox")
    expect(box.getAttribute("autocomplete")).toBe("off")
    fireEvent.change(box, { target: { value: "字".repeat(22000) } })
    expect(button("checkYaml").hasAttribute("disabled")).toBe(true)
    const switchFile = () => act(async () => { fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } }) })
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true)
    await switchFile()
    expect(fetcher).toHaveBeenCalledTimes(1)
    await switchFile()
    const target = { action: "compose", id: row.id, name: row.name, file: 1 }
    expect(fetcher.mock.calls[1][2]).toEqual(target)
    const yaml = source.yaml + "# edit\r\n"
    fireEvent.change(screen.getByRole("textbox"), { target: { value: yaml } })
    await click("checkYaml")
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(screen.getByText("2 · override.yml")).toBeTruthy()
    expect(screen.getByText("Docker.op.impact 3")).toBeTruthy()
    const body = { ...target, revision: override.revision, yaml }
    expect(fetcher.mock.calls[2][2]).toEqual(body)
    await click("applyYaml")
    expect(fetcher.mock.calls[3][2]).toEqual({ ...body, token: preview.token })
    expect(screen.getByRole("status").textContent).toContain("done")
})

test("clears source on revocation and ignores a late response after hiding", async () => {
    let deliver!: (value: unknown) => void
    fetcher.mockResolvedValueOnce(source).mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
    const page = (manage: boolean) => <Controls host={{ ...host, manage }} row={{...row, compose:true}}>info</Controls>
    const view = render(page(true))
    await click("compose")
    expect(screen.getByRole("textbox")).toBeTruthy()
    view.rerender(page(false))
    view.rerender(page(true))
    expect(screen.queryByRole("textbox")).toBeNull()
    fireEvent.click(button("compose"))
    fireEvent(document, new Event("visibilitychange"))
    await act(async () => { deliver(source) })
    expect(screen.queryByRole("textbox")).toBeNull()
})

test("server links filter authorized rows and revoked details disappear", () => {
    const other = { ...host, id: 2, containers: [{ ...row, name: "other" }] }
    fleet.nodes = [{ ...host, containers: [row] }, other]
    const view = render(<Containers server="1" />)
    expect(screen.queryByText("other")).toBeNull()
    fireEvent.click(screen.getByText("web"))
    expect(screen.getByRole("dialog")).toBeTruthy()
    fleet.nodes = [other]
    view.rerender(<Containers server="1" />)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByText("web")).toBeNull()
    expect(screen.queryByText("other")).toBeNull()
    fireEvent.click(screen.getByText("Docker.reset"))
    expect(screen.getByText("other")).toBeTruthy()
    fleet.nodes = []
    view.rerender(<Containers server="1" />)
    expect(screen.getAllByText("Docker.nodata").length).toBeGreaterThan(0)
})

test("deletion requires the stopped target name and the issued preview", async () => {
    fetcher.mockResolvedValueOnce(preview).mockResolvedValueOnce({code:"done"})
    render(<Controls host={host} row={{ ...row, state: "exited" }}>info</Controls>)
    await act(async () => { fireEvent.click(button("delete")) })
    expect(button("apply").hasAttribute("disabled")).toBe(true)
    fireEvent.change(screen.getByRole("textbox"), {target:{value:"web"}})
    await act(async () => { fireEvent.click(button("apply")) })
    expect(fetcher).toHaveBeenLastCalledWith("POST", "/api/v1/server/1/containers/control",
        expect.objectContaining({id:"123", action:"delete", confirm:"web", token:preview.token}), expect.any(AbortSignal))
    expect(screen.getByRole("status").textContent).toContain("done")
})
test("previews expire and no delayed reply survives a hidden tab or lost permission", async () => {
    vi.useFakeTimers()
    fetcher.mockResolvedValueOnce(preview)
    const view = render(<Controls host={host} row={{...row, state:"exited"}}>info</Controls>)
    await click("delete")
    await act(async () => { await vi.advanceTimersByTimeAsync(25000) })
    expect(screen.getByRole("status").textContent).toContain("expired")
    fireEvent.click(button("back"))
    let deliver!: (r: typeof preview) => void
    fetcher.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
    fireEvent.click(button("delete"))
    fireEvent(document, new Event("visibilitychange"))
    await act(async () => { deliver(preview) })
    expect(screen.queryByText("Docker.op.apply")).toBeNull()
    view.rerender(<Controls host={{...host,manage:false}} row={row}>info</Controls>)
    expect(screen.queryByRole("button")).toBeNull()
})

test.each([
    ["done", "version", "done"], ["reverted", "close", "reverted"],
    ["uncertain", "removed", "uncertain"], ["future-code", "removed", "uncertain"],
    ["done", "revoked", ""], ["done", "hidden", "done"],
])("confirmed %s across %s", async (code, event, expected) => {
    let deliver!: (value: unknown) => void
    fetcher.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
    const current = { ...host, version: "v1", containers: [row] }
    fleet.nodes = [current]
    const view = render(<Containers />)
    fireEvent.click(screen.getByText("web"))
    await act(async () => { fireEvent.click(button("restart")) })
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(button("apply"))
    expect(fetcher.mock.calls[0][2]).toEqual({action: "restart", id: row.id, name: row.name, confirm: row.name})
    if (event === "close") fireEvent.click(screen.getByText("Close"))
    if (event === "hidden") fleet.nodes = []
    else fleet.nodes = [{ ...current, version: "v2", manage: event !== "revoked", containers: event === "removed" ? [] : [row] }]
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(event === "hidden")
    if (event === "hidden") fireEvent(document, new Event("visibilitychange"))
    view.rerender(<Containers />)
    await act(async () => { deliver({ code }) })
    if (event === "hidden" || event === "revoked") {
        expect(screen.queryByText(/Docker\.op\.done/)).toBeNull()
        hidden.mockReturnValue(false)
        fleet.nodes = [current]
        fireEvent(document, new Event("visibilitychange"))
        view.rerender(<Containers />)
    }
    if (expected) expect(screen.getAllByText(new RegExp("Docker.op." + expected)).length).toBeGreaterThan(0)
    else expect(screen.queryByText(/Docker\.op\.done/)).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
})
