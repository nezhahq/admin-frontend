import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, expect, test, vi } from "vitest"
import AlertRulePage from "@/routes/alert-rule"

const auth = vi.hoisted(() => ({ profile: { id: 1, role: 0 } }))
const load = vi.hoisted(() => vi.fn())
vi.mock("@/api/api", () => ({ swrFetcher: load }))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }))
vi.mock("@/components/docker-entry", () => ({ useDockerEnabled: () => true }))
vi.mock("@/components/alert-rule", () => ({ AlertRuleCard: () => null }))
vi.mock("@/components/notification-tab", () => ({ NotificationTab: () => null }))
vi.mock("@/components/action-button-group", () => ({ ActionButtonGroup: ({children}: {children: ReactNode}) => children }))
vi.mock("@/components/header-button-group", () => ({ HeaderButtonGroup: ({children}: {children: ReactNode}) => children }))
vi.mock("@/components/copy-button", () => ({ CopyButton: ({text}: {text: string}) => <button>{text}</button> }))
vi.mock("@/components/docker-alert", () => ({
    DockerAlert: ({data, mutate}: {data?: {name: string}; mutate: () => Promise<unknown>}) =>
        data ? <input aria-label="editor" defaultValue={data.name} onChange={() => { void mutate().catch(() => {}) }} /> : <button>new container alert</button>,
}))
vi.mock("@/lib/i18n", () => ({ default: { t: (key: string) => key } }))
vi.mock("react-i18next", () => {
    const t = (key: string) => key
    return { useTranslation: () => ({ t }) }
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); load.mockReset() })
test("allow the first rule after an empty successful response with omitted data", async () => {
    auth.profile = { id: 1, role: 0 }
    load.mockResolvedValueOnce(undefined)
    render(<AlertRulePage />)
    expect(await screen.findByText("new container alert")).toBeTruthy()
    expect(load).toHaveBeenCalledWith("/api/v1/alert-rule?docker=1")
})

const rows = [{ id: 2, name: "private rule", rules: [{type: "docker", docker: {name: "internal-api"}}] }]
test.each(["account", "logout", "failure"])("private rules, selection and editor expire on %s", async event => {
    const channels = new Set<{onmessage?: () => void}>()
    vi.stubGlobal("BroadcastChannel", class {
        onmessage?: () => void
        constructor() { channels.add(this) }
        close() { channels.delete(this) }
    })
    auth.profile = { id: 1, role: 0 }
    let finish!: (data: unknown) => void
    let fail!: () => void
    load.mockResolvedValueOnce(rows).mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = resolve
        fail = () => reject(new Error("denied"))
    })).mockImplementation(() => new Promise(() => {}))
    const view = render(<AlertRulePage />)
    await screen.findByText("private rule")
    expect(screen.getByText(/internal-api/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Select row"))
    await act(async () => { fireEvent.change(screen.getByLabelText("editor"), { target: {value: "private edit"} }) })
    expect(load).toHaveBeenCalledTimes(2)
    if (event === "account") {
        auth.profile = { id: 2, role: 1 }
        view.rerender(<AlertRulePage />)
    } else if (event === "logout") {
        act(() => { Array.from(channels).forEach(c => c.onmessage?.()) })
    } else await act(async () => { fail() })
    expect(screen.queryByText("private rule")).toBeNull()
    expect(screen.queryByText(/internal-api/)).toBeNull()
    expect(screen.queryByDisplayValue("private edit")).toBeNull()
    expect(document.querySelector('[data-state="selected"]')).toBeNull()
    await act(async () => { finish(rows) })
    expect(screen.queryByText("private rule")).toBeNull()
})
