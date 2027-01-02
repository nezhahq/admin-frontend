import { useDockerEnabled } from "@/components/docker-entry"
import { renderHook } from "@testing-library/react"
import { expect, test, vi } from "vitest"

const settings = vi.hoisted(() => ({ data: { config: {} as Record<string, string> }, error: false }))
vi.mock("swr", () => ({ default: (_: string, fetcher: unknown) => {
    expect(fetcher).toBeNull()
    return settings
} }))

test("show navigation only for a compatible dashboard with fresh settings", () => {
    const { result, rerender } = renderHook(useDockerEnabled)
    expect(result.current).toBe(false)
    settings.data.config.docker_visibility = "hidden"
    rerender()
    expect(result.current).toBe(true)
    settings.error = true
    rerender()
    expect(result.current).toBe(false)
})
