import { mountPath, readDraft } from "@/lib/docker-edit"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Controls } from "@/components/docker-control"
import { DockerRoute } from "@/components/docker-route"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { parse } from "yaml"
import Containers from "@/routes/containers"
import type { NodeView } from "@/hooks/useDockerFleet"

const createFM = vi.hoisted(() => vi.fn())
const settings = vi.hoisted(() => ({ data: {config: {docker_visibility:"hidden"}}, error:false }))
vi.mock("swr", () => ({default: () => settings}))
vi.mock("@/api/fm", () => ({ createFM }))
vi.mock("@/components/fm", () => ({
    FMComponent: ({ onPick }: { onPick: (path: string) => void }) =>
        <>
            <button onClick={() => onPick("/srv/new")}>Choose</button>
            <button onClick={() => onPick("data")}>Relative</button>
            <button onClick={() => onPick("/opt/agent/data")}>Absolute</button>
        </>,
}))

const fetcher = vi.fn()
const request = vi.fn(async (path, init) => new Response(JSON.stringify({
    success: true, data: await fetcher(init.method, path, JSON.parse(init.body), init.signal),
})))
const fleet = vi.hoisted(() => ({ nodes: [] as NodeView[] | null, refresh: vi.fn() }))
vi.mock("@/hooks/useDockerFleet", async importOriginal => ({
    ...await importOriginal<typeof import("@/hooks/useDockerFleet")>(),
    useDockerFleet: () => fleet,
}))
const auth = vi.hoisted(() => ({ profile: { id: 1, role: 0 } as { id:number; role:number } | undefined }))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string, args?: { replicas?: number }) => args?.replicas ? key + " " + args.replicas : key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
const host: NodeView = { id: 1, name: "node", manage: true, can_edit: true, updated_at: 1, status: "ready", containers: [] }
const row = { name: "web", id: "123", image: "image", state: "running" }
const preview = { code: "preview", token: "one-use" }
const button = (key: string) => screen.getByRole("button", { name: "Docker.op." + key })
beforeEach(() => {
    settings.data.config.docker_visibility="hidden"
    settings.error=false
    auth.profile = { id: 1, role: 0 }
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
    show({health:"starting"})
    expect(button("run").hasAttribute("disabled")).toBe(true)
    expect(button("restart").hasAttribute("disabled")).toBe(false)
    show({health:"healthy"})
    expect(button("run").hasAttribute("disabled")).toBe(false)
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

test("unrelated updates preserve an authorized draft, while loss of editor access clears it", async () => {
    const target = { ...row, compose: true }
    const other = { ...row, name: "other", id: "456" }
    fleet.nodes = [{ ...host, version: "a", containers: [target, other] }]
    const view = render(<Containers />)
    fireEvent.click(screen.getByText("web"))
    fetcher.mockResolvedValueOnce(source)
    await click("compose")
    fireEvent.change(screen.getByLabelText("Compose YAML"), { target: { value: "private" } })
    fleet.nodes = [{ ...host, version: "b", containers: [target, { ...other, state: "exited" }] }]
    view.rerender(<Containers />)
    expect(screen.getByDisplayValue("private")).toBeTruthy()
    fleet.nodes = [{ ...fleet.nodes![0], can_edit: false, disabled_reason: "transport" }]
    view.rerender(<Containers />)
    expect(screen.queryByDisplayValue("private")).toBeNull()
    expect(button("compose").hasAttribute("disabled")).toBe(true)
    expect(button("stop").hasAttribute("disabled")).toBe(false)
    expect(screen.getByText("Docker.op.transport")).toBeTruthy()
})

test.each(["logout","target"])("clears drafts across %s even when the original container returns", async event => {
    const page = (id:string) => <Controls host={host} row={{...row,id,compose:true}}>info</Controls>
    const view = render(page(row.id))
    fetcher.mockResolvedValueOnce(source)
    await click("compose")
    fireEvent.change(screen.getByLabelText("Compose YAML"), { target: { value: "private" } })
    if (event === "logout") auth.profile = undefined
    view.rerender(page(event === "target" ? "changed" : row.id))
    auth.profile = { id:1, role:0 }
    view.rerender(page(row.id))
    expect(screen.queryByDisplayValue("private")).toBeNull()
    expect(button("compose")).toBeTruthy()
})

test("expired Compose confirmation returns to the draft and requires a fresh token", async () => {
    vi.useFakeTimers()
    const plan = { ...preview, compose: true, project: "shop", service: "web", affected: ["web-1","web-2"], replicas: 1 }
    fetcher.mockResolvedValueOnce(source).mockResolvedValueOnce(plan)
        .mockResolvedValueOnce({ ...plan, token: "fresh" }).mockResolvedValueOnce({ code: "done" })
    render(<Controls host={host} row={{...row, compose:true}}>info</Controls>)
    await click("compose")
    fireEvent.change(screen.getByLabelText("Compose YAML"), { target: { value: "draft" } })
    await click("checkYaml")
    expect(screen.getByText("shop / web")).toBeTruthy()
    expect(screen.getByText("2 → 1")).toBeTruthy()
    expect(screen.getByText("web-1, web-2")).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(25000) })
    expect(screen.getByDisplayValue("draft")).toBeTruthy()
    expect(screen.queryByText("Docker.op.applyYaml")).toBeNull()
    await click("checkYaml")
    expect(fetcher.mock.calls[2][2]).toMatchObject({ yaml: "draft", revision: source.revision })
    expect(fetcher.mock.calls[2][2].token).toBeUndefined()
    await click("applyYaml")
    expect(fetcher.mock.calls[3][2]).toMatchObject({ yaml: "draft", revision: source.revision, token: "fresh" })
})

test("incomplete monitoring is distinct from an empty inventory", () => {
    fleet.nodes = [{ ...host, status:"limit", containers:null }, { ...host, id:2, monitoring_skipped:4 }]
    render(<Containers />)
    expect(screen.getByRole("alert").textContent).toContain("Docker.partial")
    expect(screen.getByRole("alert").textContent).toContain("Docker.skipped")
    expect(screen.queryByText("Docker.empty")).toBeNull()
})

test.each(["run","compose"])("restricts %s with a proxy terminating TLS", async action => {
    vi.stubGlobal("location", { protocol:"https:", hostname:"proxy.invalid" })
    render(<Controls host={{...host,can_edit:false,disabled_reason:"transport"}} row={{...row,compose:action==="compose"}}>info</Controls>)
    expect(button(action).hasAttribute("disabled")).toBe(true)
    expect(screen.getByText("Docker.op.transport")).toBeTruthy()
    expect(fetcher).not.toHaveBeenCalled()
})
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

test("Docker Run masks values and preserves dual-stack bindings during edits", async () => {
    const ports={"443/tcp":[{HostIp:"0.0.0.0",HostPort:"8443"},{HostIp:"::",HostPort:"8443"}]}
    const spec={container_name:"web",image:"demo/cache:7",ports,network_mode:"bridge",restart:"no",environment:["TOKEN=a=b"],volumes:[]}
    fetcher.mockResolvedValueOnce({code:"source",revision:source.revision,yaml:JSON.stringify(spec)})
        .mockResolvedValueOnce({...preview,after:"rebuild"}).mockResolvedValueOnce({code:"done"})
    render(<Controls host={host} row={{...row,compose:false}}>info</Controls>)
    await click("run")
    expect(screen.getByDisplayValue("a=b").getAttribute("type")).toBe("password")
    fireEvent.change(screen.getAllByLabelText("Docker.op.hostPort")[1],{target:{value:"9443"}})
    await click("checkYaml")
    await click("applyYaml")
    const body=fetcher.mock.calls[2][2]
    expect(body).toMatchObject({action:"run",revision:source.revision,token:preview.token})
    ports["443/tcp"][1].HostPort="9443"
    expect(JSON.parse(body.yaml)).toEqual(spec)
})

test("undoing one form change restores its original value while keeping other edits", () => {
    for (const [text, service] of [
        ["services:\n  web:\n    image: 'demo'\n    restart: no\n", "web"],
        [JSON.stringify({container_name:"web",image:"demo",network_mode:"bridge",restart:"no",ports:{},environment:[],volumes:[]}), undefined],
    ] as const) {
        const draft = readDraft(text, service)!
        draft.write({...draft.values, image:[["other"]], restart:[["always"]]})
        const result = draft.write({...draft.values, restart:[["always"]]})
        expect(result).toContain(service ? "image: 'demo'" : '"image":"demo"')
        expect(result).toContain("always")
        expect(draft.write(draft.values)).toBe(text)
    }
})

test("switches between visual and YAML without replacing other services", async()=>{
    const yaml="# keep\nservices:\n  web:\n    image: nginx\n    volumes: [./data:/data:ro]\n  worker:\n    image: busybox\n"
    fetcher.mockResolvedValueOnce({...source,yaml,service:"web"})
    render(<Controls host={host} row={{...row,compose:true}}>info</Controls>)
    await click("compose")
    fireEvent.change(screen.getByDisplayValue("nginx"),{target:{value:"nginx:alpine"}})
    await click("yaml")
    const box=screen.getByLabelText("Compose YAML") as HTMLTextAreaElement
    expect(box.value).toContain("# keep")
    expect(box.value).toContain("image: busybox")
    expect(box.value).toContain("image: nginx:alpine")
    fireEvent.change(box,{target:{value:box.value.replace("nginx:alpine","nginx:stable")}})
    await click("visual")
    expect(screen.getByDisplayValue("nginx:stable")).toBeTruthy()
})

test("Run refuses an untrusted transport and clears secrets on hide", async()=>{
    const spec={container_name:"web",image:"demo/cache:7",ports:{},network_mode:"bridge",restart:"no",environment:["KEY=protected"],volumes:[]}
    fetcher.mockResolvedValueOnce({code:"source",revision:source.revision,yaml:JSON.stringify(spec)})
    const current={...row,compose:false}
    const view=render(<Controls host={host} row={current}>info</Controls>)
    await click("run")
    expect(screen.getByDisplayValue("protected")).toBeTruthy()
    fireEvent(document,new Event("visibilitychange"))
    expect(screen.queryByDisplayValue("protected")).toBeNull()
    vi.stubGlobal("location",{protocol:"http:",hostname:"remote.invalid"})
    view.rerender(<Controls host={host} row={current}>info</Controls>)
    expect(button("run").hasAttribute("disabled")).toBe(true)
})
test("Compose reads files by index, protects unsaved edits and applies only the validated draft", async () => {
    const files = ["compose.yml", "override.yml"]
    const override = { ...source, files, revision: "b".repeat(64) }
    fetcher.mockResolvedValueOnce({ ...source, files }).mockResolvedValueOnce(override)
        .mockResolvedValueOnce({ ...preview, compose: true, replicas: 3, project:"app", service:"web", affected:["app-web-1"] }).mockResolvedValueOnce({ code: "done" })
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
    expect(screen.getByText("Docker.op.impact")).toBeTruthy()
    expect(screen.getByText("1 → 3")).toBeTruthy()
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

test("Compose uses the project directory and keeps other mounts intact", async () => {
    const yaml = "# keep\nservices:\n  web:\n    image: demo\n    volumes:\n      - ./data:/data:ro\n      - /srv/web2/conf:/conf:rw\n      - cache:/cache\n      - ${HOME}/log:/log\n"
    fetcher.mockResolvedValueOnce({...source, yaml, service:"web", work_dir:"/srv/web"})
    render(<Controls host={host} row={{...row, compose:true}}>info</Controls>)
    await click("compose")
    const modes = () => screen.getAllByLabelText("Docker.op.pathType") as HTMLSelectElement[]
    expect(modes().map(s => s.value)).toEqual(["relative","absolute"])
    expect(button("checkYaml").hasAttribute("disabled")).toBe(true)
    fireEvent.change(modes()[0], {target:{value:"absolute"}})
    expect(screen.getByDisplayValue("/srv/web/data")).toBeTruthy()
    fireEvent.change(modes()[0], {target:{value:"relative"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(true)
    fireEvent.change(modes()[1], {target:{value:"relative"}})
    expect(screen.getByDisplayValue("../web2/conf")).toBeTruthy()
    await click("yaml")
    const text = (screen.getByLabelText("Compose YAML") as HTMLTextAreaElement).value
    for (const path of ["./data:/data:ro","../web2/conf:/conf:rw","cache:/cache","${HOME}/log:/log"])
        expect(text).toContain(path)
    await click("visual")
    fireEvent.click(screen.getByRole("button",{name:"Docker.op.addDocker.op.mounts"}))
    expect(modes()[2].value).toBe("relative")
    fireEvent.change(modes()[2],{target:{value:"absolute"}})
    expect(modes()[2].value).toBe("absolute")
    fireEvent.change(screen.getByDisplayValue("./data"), {target:{value:""}})
    fireEvent.change(modes()[0],{target:{value:"absolute"}})
    expect(modes()[0].value).toBe("absolute")
})

test("Run allows named volumes but rejects relative bind paths", async () => {
    const spec={container_name:"web",image:"demo",network_mode:"bridge",restart:"no",ports:{},environment:[],volumes:["/srv/data:/data:ro","db:/db"]}
    fetcher.mockResolvedValueOnce({code:"source",revision:source.revision,yaml:JSON.stringify(spec)})
    render(<Controls host={host} row={{...row,compose:false}}>info</Controls>)
    await click("run")
    expect(screen.queryByLabelText("Docker.op.pathType")).toBeNull()
    const input=screen.getByDisplayValue("/srv/data")
    fireEvent.change(input,{target:{value:"./data"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(true)
    fireEvent.change(input,{target:{value:"/srv/other"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(false)
})

test("Compose paths round-trip by component, even outside the project", () => {
    for (const [full,relative] of [["/a/b","./"],["/a/b/c d","./c d"],["/a/bb/c","../bb/c"],["/","../../"],["/opt/测试","../../opt/测试"]]) {
        expect(mountPath("/a/b",full,true)).toBe(relative)
        expect(mountPath("/a/b",relative,false)).toBe(full)
    }
})

test("editing Compose preserves override semantics and sibling integer precision", () => {
    const source = `services:
  api:
    image: demo
    ports: !override ["8080:80"]
    environment:
      SERIAL: 9007199254740995
  worker:
    image: worker
    environment:
      SERIAL: 9007199254740995
      QUOTED: "9007199254740995"
`
    const draft = readDraft(source, "api")!
    const saved = draft.write({ ...draft.values, image: [["demo:v2"]], ports: [["", "8081", "80", "tcp"]] })
    expect(saved).toMatch(/ports: !override/)
    expect(saved).toContain("8081:80")
    expect(saved).not.toContain("8080:80")
    expect(saved.match(/SERIAL: 9007199254740995/g)).toHaveLength(2)
    expect(saved).toContain('QUOTED: "9007199254740995"')
})

test.each([0, 1])("a delayed picker follows the selected mount or cancels after deleting row %i", async removed => {
    let finish!: (session: { session_id: string }) => void
    createFM.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const yaml = "services:\n  web:\n    volumes: [/a:/data, /b:/conf, /c:/logs]\n"
    fetcher.mockResolvedValueOnce({ ...source, yaml, service: "web", work_dir: "/srv" })
    render(<Controls host={host} row={{ ...row, compose: true }}>info</Controls>)
    await click("compose")
    fireEvent.click(screen.getAllByLabelText("Docker.op.browse")[1])
    fireEvent.click(screen.getAllByLabelText("Docker.op.removeDocker.op.mounts")[removed])
    await act(async () => finish({ session_id: "test" }))
    if (removed === 0) fireEvent.click(screen.getByText("Choose"))
    else expect(screen.queryByText("Choose")).toBeNull()
    await click("yaml")
    const saved = (screen.getByLabelText("Compose YAML") as HTMLTextAreaElement).value
    expect(saved).toContain("/c:/logs")
    if (removed === 0) expect(saved).toContain("/srv/new:/conf")
    else expect(saved).not.toContain("/conf")
})

test.each(["failed", "removed", "account", "offline"])("a Compose receipt follows authorization after %s refresh", async mode => {
    const current = { ...host, containers: [{ ...row, compose: true }] }
    fleet.nodes = [current]
    const view = render(<Containers />)
    fireEvent.click(screen.getByText("web"))
    let deliver!: (value: unknown) => void
    fetcher.mockResolvedValueOnce(source).mockResolvedValueOnce({
        ...preview, compose: true, project: "shop", service: "web", affected: ["web"], replicas: 1,
    }).mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
    await click("compose")
    fireEvent.change(screen.getByLabelText("Compose YAML"), { target: { value: "draft" } })
    await click("checkYaml")
    fireEvent.click(button("applyYaml"))
    fleet.nodes = mode === "removed" ? [] : null
    if (mode === "offline") fleet.nodes = [{ ...current, status:"offline", manage:undefined, containers:null }]
    if (mode === "account") auth.profile = { id: 2, role: 0 }
    view.rerender(<Containers />)
    await act(async () => deliver({ code: "uncertain" }))
    expect(screen.queryByText(/Docker\.op\.uncertain/)).toBeNull()
    fleet.nodes = [current]
    auth.profile = { id: 1, role: 0 }
    view.rerender(<Containers />)
    expect(!!screen.queryByText(/Docker\.op\.uncertain/)).toBe(mode === "failed" || mode === "offline")
})

const runSpec = { container_name:"web", image:"demo", network_mode:"bridge", restart:"no", volumes:["/old:/data"], environment:[], ports:{} }
test.each(["compose","run"])("%s only rebases an absolute picker result", async action => {
    const compose = action === "compose"
    const yaml = compose ? "services:\n  web:\n    volumes: [./old:/data]\n" : JSON.stringify(runSpec)
    fetcher.mockResolvedValueOnce({ ...source, compose, yaml, service:compose ? "web":undefined, work_dir:"/srv/web" })
    createFM.mockResolvedValue({session_id:"pick"})
    render(<Controls host={host} row={{ ...row, compose }}>info</Controls>)
    await click(action)
    await click("browse")
    fireEvent.click(screen.getByText("Relative"))
    expect(screen.getByDisplayValue(compose ? "./old":"/old")).toBeTruthy()
    await click("browse")
    fireEvent.click(screen.getByText("Absolute"))
    const path = (screen.getByLabelText("Docker.op.hostPath") as HTMLInputElement).value
    expect(compose ? mountPath("/srv/web",path,false) : path).toBe("/opt/agent/data")
})

test("image edits preserve a sibling config's octal mode and source bytes", () => {
    const text = "services:\r\n  api:\r\n    image: demo # old\r\n  worker:\r\n    configs:\r\n      - source: settings\r\n        mode: 0440\r\n"
    const draft = readDraft(text, "api")!
    const saved = draft.write({ ...draft.values, image: [["demo:v2"]] })
    const worker = (src: string) => parse(src, {version:"1.1"}).services.worker
    expect(worker(saved)).toEqual(worker(text))
    expect(saved).toBe(text.replace("image: demo", "image: demo:v2"))
})

test("confirmation on another server keeps an unread result", async () => {
    let deliver!: (r: unknown) => void
    fetcher.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve })).mockResolvedValueOnce({code:"done"})
    fleet.nodes = [{ ...host, containers:[row] }, { ...host, id:2, containers:[{...row,name:"second"}] }]
    render(<Containers />)
    fireEvent.click(screen.getByText("web"))
    await click("restart")
    fireEvent.click(button("apply"))
    fireEvent.click(screen.getByText("Close"))
    fireEvent.click(screen.getByText("second"))
    await click("restart")
    await act(async () => deliver({code:"uncertain"}))
    await click("apply")
    expect(screen.getByText(/#1 .*uncertain/)).toBeTruthy()
    expect(screen.getByText(/#2 .*done/)).toBeTruthy()
})

test.each(["run","compose"])("%s preview timeout preserves the draft and original revision", async action => {
    vi.useFakeTimers()
    const compose = action==="compose"
    fetcher.mockResolvedValueOnce({ ...source, compose, yaml:compose ? source.yaml:JSON.stringify(runSpec) })
        .mockImplementationOnce((_, __, ___, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error()))))
        .mockResolvedValueOnce({ code:"conflict" })
    render(<Controls host={host} row={{ ...row, compose }}>info</Controls>)
    await click(action)
    if (!compose) fireEvent.click(screen.getByText("JSON"))
    const next = compose ? "services: { web: {} }" : JSON.stringify({...runSpec,image:"new"})
    fireEvent.change(screen.getByRole("textbox"),{target:{value:next}})
    fireEvent.click(button("checkYaml"))
    await act(async () => { await vi.advanceTimersByTimeAsync(25000) })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(screen.getByDisplayValue(next)).toBeTruthy()
    await click("checkYaml")
    expect(fetcher.mock.calls[2][2]).toEqual(fetcher.mock.calls[1][2])
    expect(fetcher.mock.calls[2][2]).toMatchObject({revision:source.revision, yaml:next})
    expect(screen.getByRole("status").textContent).toContain("conflict")
    expect(screen.queryByText("Docker.op.applyYaml")).toBeNull()
})

test.each(["disabled","logout","permission","failed page"])("settings refresh pauses the editor before %s", async loss => {
    const page = () => <MemoryRouter initialEntries={["/dashboard/containers"]}><Routes>
        <Route path="/dashboard/containers" element={<DockerRoute />} />
        <Route path="/dashboard" element={<div>redirect</div>} />
    </Routes></MemoryRouter>
    const initial = [{ ...host, containers:[{ ...row,compose:true }] }]
    fleet.nodes = initial
    const view = render(page())
    fireEvent.click(await screen.findByText("web"))
    fetcher.mockResolvedValueOnce(source)
    await click("compose")
    fireEvent.change(screen.getByRole("textbox"),{target:{value:"private"}})
    if (loss==="failed page") fleet.nodes = null
    else settings.error = true
    view.rerender(page())
    expect(screen.queryByText("redirect")).toBeNull()
    expect(screen.queryByDisplayValue("private")).toBeNull()
    expect(screen.queryByText("web")).toBeNull()
    settings.error = false
    fleet.nodes = initial
    view.rerender(page())
    expect(screen.getByDisplayValue("private")).toBeTruthy()
    if (loss==="disabled") settings.data.config.docker_visibility=""
    if (loss==="logout") auth.profile=undefined
    if (loss==="permission") fleet.nodes=[{ ...initial[0],can_edit:false }]
    if (loss==="failed page") fleet.nodes=[]
    view.rerender(page())
    expect(screen.queryByDisplayValue("private")).toBeNull()
    if (loss==="disabled" || loss==="logout") expect(screen.getByText("redirect")).toBeTruthy()
})

test("an uncertain preview is retryable but an uncertain execution is final", async () => {
    fetcher.mockResolvedValueOnce(source).mockResolvedValueOnce({code:"uncertain"})
        .mockResolvedValueOnce({...preview,compose:true,project:"shop",service:"web",replicas:1,affected:["web"]})
        .mockRejectedValueOnce(new Error("timeout"))
    render(<Controls host={host} row={{...row,compose:true}}>info</Controls>)
    await click("compose")
    fireEvent.change(screen.getByRole("textbox"),{target:{value:"draft"}})
    await click("checkYaml")
    expect(screen.getByDisplayValue("draft")).toBeTruthy()
    await click("checkYaml")
    await click("applyYaml")
    expect(screen.getByRole("status").textContent).toContain("uncertain")
    expect(screen.queryByText("Docker.op.applyYaml")).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(4)
})

test.each([403,200])("an authorization error (%i) during preview clears the draft", async status => {
    fetcher.mockResolvedValueOnce(source)
    render(<Controls host={host} row={{...row,compose:true}}>info</Controls>)
    await click("compose")
    fireEvent.change(screen.getByRole("textbox"),{target:{value:"draft"}})
    request.mockResolvedValueOnce(new Response(JSON.stringify({success:false,error:"权限不足"}),{status}))
    await click("checkYaml")
    expect(screen.queryByDisplayValue("draft")).toBeNull()
    fireEvent.click(button("back"))
    expect(screen.queryByDisplayValue("draft")).toBeNull()
    expect(button("compose")).toBeTruthy()
})

test.each(["","0"])("an unchanged dynamic host port %s allows only policy changes", async HostPort => {
    const spec = {...runSpec,ports:{"80/tcp":[{HostIp:"",HostPort}]}}
    fetcher.mockResolvedValueOnce({code:"source",revision:source.revision,yaml:JSON.stringify(spec)})
    render(<Controls host={host} row={{...row,compose:false}}>info</Controls>)
    await click("run")
    fireEvent.change(screen.getByDisplayValue("no"), {target:{value:"always"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(false)
    fireEvent.change(screen.getByDisplayValue("demo"), {target:{value:"changed"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(true)
    fireEvent.change(screen.getByLabelText("Docker.op.hostPort"), {target:{value:"8000"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(false)
})

test("locked mixed mounts stay untouched when changing the image", async () => {
    const yaml = "services:\n  web:\n    image: demo\n    volumes:\n      - /srv/data:${DATA_TARGET}\n      - { type: volume, source: logs, target: /logs }\n"
    fetcher.mockResolvedValueOnce({...source,service:"web",yaml})
    render(<Controls host={host} row={{...row,compose:true}}>info</Controls>)
    await click("compose")
    fireEvent.change(screen.getByDisplayValue("demo"), {target:{value:"changed"}})
    expect(button("checkYaml").hasAttribute("disabled")).toBe(false)
    await click("yaml")
    expect((screen.getByLabelText("Compose YAML") as HTMLTextAreaElement).value).toBe(yaml.replace("demo","changed"))
})
