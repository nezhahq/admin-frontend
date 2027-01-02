import { csrfHeaders, FetcherMethod } from "@/api/api"
import { inventory, watchDockerViews } from "./docker-keys"

export class DockerRequestRejected extends Error {}

// Avoid redirects, shared caches and error strings derived from private bodies.
export async function dockerRequest<T>(path: string, signal: AbortSignal, headers: Record<string,string> = {}, body?: object): Promise<T> {
    const response = await fetch(path, {
        mode: "same-origin", cache: "no-store", redirect: "error", signal,
        method: body ? "POST" : "GET",
        headers: body ? { ...headers, "Content-Type": "application/json", ...csrfHeaders(FetcherMethod.POST, path) } : headers,
        body: JSON.stringify(body),
    })
    const result = response.ok && await response.json()
    // The Dashboard may return localized denials in a successful HTTP envelope.
    if (response.status === 401 || response.status === 403 || result?.success === false)
        throw new DockerRequestRejected()
    if (result.success !== true || signal.aborted) throw new Error("Unavailable")
    return result.data
}

// One in-flight read, one timer and one authorized base per open view.
// Hiding or revoking a view drops its base. Even an unresponsive fetch
// cannot block the next cycle or restore data after the deadline.
export function observeDocker<T>(
    read: (signal: AbortSignal, previous?: T) => Promise<T>,
    publish: (page?: T | null) => void,
    period: number,
    timeout = 10000,
) {
    let cached: T | undefined
    let pending: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    function cancel() {
        clearTimeout(timer)
        pending?.abort()
        pending = undefined
    }
    function finish(page?: T | null) {
        cancel()
        cached = period ? page ?? undefined : undefined
        publish(page)
        if (period && page !== undefined) timer = setTimeout(refresh, period)
    }
    function clear() { finish() }
    async function refresh() {
        if (document.hidden) return clear()
        cancel()
        const task = new AbortController()
        pending = task
        timer = setTimeout(() => finish(null), timeout)
        try {
            const page = await read(task.signal, cached)
            if (!task.signal.aborted) finish(page)
        } catch {
            if (!task.signal.aborted) finish(null)
        }
    }
    const unwatch = watchDockerViews(clear, refresh)
    document.addEventListener("visibilitychange", refresh)
    void refresh()
    function close() {
        unwatch()
        cancel()
        document.removeEventListener("visibilitychange", refresh)
    }
    return { refresh, close }
}

export function observeInventory(id: number, publish: (page?: Inventory | null) => void) {
    return observeDocker<Inventory>(async signal => {
        const raw = await dockerRequest<Inventory>("/api/v1/server/" + id + "/containers", signal)
        return acceptPage(undefined, inventory(raw))
    }, publish, 0).close
}

export interface Inventory {
    server_time?: number
    manage?: boolean
    can_edit?: boolean
    disabled_reason?: "transport" | "read_only" | "agent_transport" | "commands_disabled" | "proxy" | "not_admin"
    monitoring_skipped?: number
    status: "ready" | "pending" | "error" | "stale" | "disabled" | "unavailable" | "offline" | "limit"
    updated_at: number
    version?: string
    unchanged?: boolean
    polling?: boolean
    containers: Array<{
        id: string
        name: string
        image: string
        created?: number
        started?: number
        state: string
        compose?: boolean
        health?: string
        network_mode?: string
        ports?: "limit" | { IP?: string; PrivatePort: number; PublicPort?: number; Type: string }[]
    }> | null
}

export function acceptPage(prior: Inventory | undefined, next: Inventory): Inventory {
    if (next.status !== "ready") {
        return { status: next.status, polling: next.polling, updated_at: next.updated_at, monitoring_skipped: next.monitoring_skipped, containers: null }
    }
    if (next.unchanged) {
        if (!prior?.version || prior.version !== next.version || !prior.containers || next.containers)
            throw new Error("Invalid version")
        return { ...next, containers: prior.containers }
    }
    const rows = next.containers
    if (!Array.isArray(rows) || rows.length > 512 ||
        new Set(rows.map(r => r.id)).size !== rows.length || new Set(rows.map(r => r.name)).size !== rows.length)
        throw new Error("Invalid inventory")
    return next
}
