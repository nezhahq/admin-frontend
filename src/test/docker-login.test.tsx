import { act, cleanup, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { SWRConfig } from "swr"
import { afterEach, expect, test, vi } from "vitest"
import useSetting from "@/hooks/useSetting"
import { AuthProvider, useAuth } from "@/hooks/useAuth"
import { useDockerEnabled } from "@/components/docker-entry"

const read = vi.hoisted(() => vi.fn())
vi.mock("@/api/api", () => ({ swrFetcher: read, revokeServerSession: async () => true }))
vi.mock("@/api/user", () => ({ login: vi.fn(), getProfile: vi.fn().mockResolvedValue({ id: 1, role: 0 }) }))

afterEach(() => { cleanup(); read.mockReset() })
test("SPA login replaces guest settings, logout and legacy login remove the entry", async () => {
    read.mockResolvedValueOnce({config: {}})
        .mockResolvedValueOnce({config: {docker_visibility: "authorized"}})
        .mockResolvedValue({config: {}})
    let auth!: ReturnType<typeof useAuth>
    function Page() {
        auth = useAuth()
        const {data} = useSetting()
        const enabled = useDockerEnabled()
        return <div>{!data ? "loading" : enabled ? "enabled" : "absent"}</div>
    }
    render(<MemoryRouter><SWRConfig value={{ provider: () => new Map() }}>
        <AuthProvider><Page /></AuthProvider>
    </SWRConfig></MemoryRouter>)
    await screen.findByText("absent")
    await act(async () => { await auth.login("test", "dummy") })
    await screen.findByText("enabled")
    await act(async () => { await auth.logout() })
    await screen.findByText("absent")
    await act(async () => { await auth.loginOauth2() })
    expect(read).toHaveBeenCalledTimes(4)
    expect(screen.queryByText("enabled")).toBeNull()
})
