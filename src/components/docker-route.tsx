import { useAuth } from "@/hooks/useAuth"
import { watchDockerViews } from "@/lib/docker-keys"
import { lazy, Suspense, useEffect, useState, type ComponentType } from "react"
import { SWRConfig } from "swr"
import { Navigate, useSearchParams } from "react-router-dom"
import { useDockerAvailability, useDockerEnabled } from "./docker-entry"

const Fleet = lazy(() => import("@/routes/containers"))

export function DockerRoute() {
    const enabled = useDockerAvailability()
    const { profile: user } = useAuth()
    const [params] = useSearchParams()
    const requested = params.get("server") || ""
    const server = /^[1-9]\d*$/.test(requested) ? requested : "*"
    if (enabled === false || !user) return <Navigate to="/dashboard" replace />
    return <Suspense fallback={null}><Fleet key={[user.id, user.role, server].join("/")} server={server} paused={!enabled} /></Suspense>
}

// Discard the private SWR cache, editors and selection together on a session
// change. Replies for a previous session can only update its detached cache.
const privateCache = { provider: () => new Map() }

export function DockerRuleScope({ list: List }: { list: ComponentType<{ docker: boolean }> }) {
    const { profile } = useAuth()
    const enabled = useDockerEnabled()
    const [epoch, reset] = useState(0)
    useEffect(() => watchDockerViews(() => reset(n => n + 1), () => {}), [])
    if (!profile) return null
    return <SWRConfig key={[profile.id, profile.role, epoch].join("/")} value={privateCache}>
        <List docker={enabled && profile.role === 0} />
    </SWRConfig>
}
