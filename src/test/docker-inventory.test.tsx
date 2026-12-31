import { DockerNetwork } from "@/components/docker-network"
import { DockerUptime } from "@/components/docker-uptime"
import { acceptPage } from "@/lib/docker-inventory"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))

const networkRow = { name: "web", state: "running", id: "id", image: "app" }
afterEach(cleanup)

test("uses fresh server time with unchanged rows and hides unavailable times", () => {
    const row = { ...networkRow, started: 110 }
    const prior = { status: "ready" as const, version: "v", updated_at: 1, containers: [row] }
    const next = acceptPage(prior, { ...prior, unchanged: true, containers: null, server_time: 310 })
    const view = render(<DockerUptime row={next.containers![0]} now={next.server_time} />)
    expect(screen.getByText(/00:03:20/)).toBeTruthy()
    expect(document.querySelector("time")?.dateTime).toBe(new Date(110000).toISOString())
    for (const change of [{ state: "exited" }, { started: 999 }]) {
        view.rerender(<DockerUptime row={{ ...row, ...change }} now={310} />)
        expect(document.querySelector("time")).toBeNull()
    }
})

test("replaces an entire page and rejects duplicate identities", () => {
    const rows = [networkRow, { ...networkRow, id: "other", name: "api" }]
    const old = { status: "ready" as const, updated_at: 1, containers: rows }
    expect(acceptPage(old, { ...old, containers: [] }).containers).toEqual([])
    expect(() => acceptPage(old, { ...old, containers: [networkRow, networkRow] })).toThrow()
    expect(old.containers).toHaveLength(2)
})

test("distinguishes shared networks, dual-stack publishing, expose and missing data", () => {
    const view = render(<DockerNetwork row={{ ...networkRow, network_mode: "container:worker", ports: [
        { IP: "192.0.2.1", PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
        { IP: "2001:db8::1", PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
        { PrivatePort: 53, Type: "udp" },
    ] }} />)
    expect(screen.getByText("container:worker")).toBeTruthy()
    expect(screen.getByText(/192\.0\.2\.1:8080/)).toBeTruthy()
    expect(screen.getByText(/\[2001:db8::1\]:8080/)).toBeTruthy()
    expect(screen.getByText("Docker.exposed")).toBeTruthy()
    expect(screen.getByText("53/udp")).toBeTruthy()
    view.rerender(<DockerNetwork row={{ ...networkRow, ports: "limit" }} />)
    expect(screen.getByText("Docker.limit")).toBeTruthy()
    view.rerender(<DockerNetwork row={{ ...networkRow, ports: [] }} />)
    expect(screen.getByText("Docker.noBindings")).toBeTruthy()
    view.rerender(<DockerNetwork row={networkRow} />)
    expect(screen.getAllByText("Docker.unreported")).toHaveLength(2)
})

test("replaces admin details on a viewer role change", () => {
    const prior = { status: "ready" as const, version: "v", updated_at: 1, containers: [{ ...networkRow, network_mode: "private" }] }
    const next = acceptPage(prior, { ...prior, version: "m-v", containers: [{ ...networkRow, network_mode: "custom", ports: [] }] })
    expect(JSON.stringify(next)).not.toContain("private")
    expect(() => acceptPage(prior, { ...next, unchanged: true })).toThrow()
})
