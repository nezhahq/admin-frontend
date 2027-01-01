import { act, renderHook } from "@testing-library/react"
import { attention, currentHealth, readFleet, useDockerFleet, type NodeView } from "@/hooks/useDockerFleet"
import { afterEach, expect, test, vi } from "vitest"

const signal = new AbortController().signal
const node = (id: number): NodeView => ({
    name: "edge", id, version: "v1", status: "ready", updated_at: 100,
    containers: [{ name: "web", id: "cid", image: "nginx", state: "running" }],
})
const batch = (nodes: unknown[], next?: number) => new Response(JSON.stringify({ success: true, data: { nodes, next } }))
test("settings revalidation requires a fresh authorized fleet and a denial clears the previous one", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(batch([node(1)])).mockResolvedValueOnce(new Response("",{status:403}))
    vi.stubGlobal("fetch",fetch)
    const {result, rerender} = renderHook((paused:boolean) => useDockerFleet(paused),{initialProps:false})
    await act(async () => {})
    expect(result.current.nodes?.[0].id).toBe(1)
    rerender(true)
    expect(result.current.nodes).toBeNull()
    rerender(false)
    await act(async () => {})
    expect(result.current.nodes).toEqual([])
    expect(fetch.mock.calls[1][1].headers).toEqual({})
})
test.each([
    ["running", true], ["exited", false], ["paused", false], ["created", false],
    ["dead", true], ["restarting", true],
] as const)("unhealthy evidence respects lifecycle %s", (state, expected) => {
    const row = { ...node(1).containers![0], state, health: "unhealthy" }
    expect(attention(row)).toBe(expected)
    expect(currentHealth(row)).toBe(state === "running" ? "unhealthy" : undefined)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test("manual refresh reuses the authorized base, a timeout clears it and shutdown stops polling", async () => {
    vi.useFakeTimers()
    let late!: (page: Response) => void
    const fetch = vi.fn().mockResolvedValueOnce(batch([node(7)]))
        .mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
        .mockResolvedValueOnce(batch([node(8)]))
    vi.stubGlobal("fetch", fetch)
    const {result, unmount} = renderHook(useDockerFleet)
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await tick(0)
    expect(result.current.nodes?.[0].id).toBe(7)
    act(() => { result.current.refresh() })
    expect(fetch.mock.calls[1][1].headers["X-Nezha-Inventory"]).toBe("7:v1")
    await tick(15000)
    expect(result.current.nodes).toBeNull()
    expect(result.current.busy).toBe(false)
    await tick(30000)
    expect(fetch.mock.calls[2][1].headers).toEqual({})
    await act(async () => { late(batch([node(7)])) })
    expect(result.current.nodes?.[0].id).toBe(8)
    unmount()
    await tick(60000)
    expect(fetch).toHaveBeenCalledTimes(3)
})

test("scopes identical IDs per host, revokes absent nodes and removes stale inventory", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(batch([{ ...node(2), status: "stale" }], 2))
        .mockResolvedValueOnce(batch([{ ...node(3), version: "v2", containers: [{...node(3).containers![0], name: "cache", state: "exited"}] }]))
    vi.stubGlobal("fetch", fetch)
    const rows = await readFleet([node(1),node(2),node(3)], signal)
    expect(rows.map(n => n.id)).toEqual([2,3])
    expect(rows[0].containers).toBeNull()
    expect(rows[1].containers?.[0].name).toBe("cache")
    expect(attention(rows[1].containers![0])).toBe(false)
    expect(fetch.mock.calls[1][0]).toContain("?after=2")
    expect(fetch.mock.calls[1][1].headers["X-Nezha-Inventory"]).toBe("3:v1")
})
test("stale or denied replies cannot reuse cached rows", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(batch([{ ...node(1), containers: null, unchanged: true, version: "lost" }]))
        .mockResolvedValueOnce(new Response("",{status:403}))
    vi.stubGlobal("fetch", fetch)
    await expect(readFleet([node(1)], signal)).rejects.toThrow()
    await expect(readFleet([node(1)], signal)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(2)
})
test("refuses a non-advancing cursor or disabled endpoint", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(batch([node(1)], 3))
        .mockResolvedValueOnce(new Response(JSON.stringify({success:true,data:{disabled:true,nodes:[]}})))
    vi.stubGlobal("fetch",fetch)
    await expect(readFleet([],signal)).rejects.toThrow()
    await expect(readFleet([],signal)).rejects.toThrow()
})
