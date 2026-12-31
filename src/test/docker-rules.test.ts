import { deleteSelection, updateContainerRule } from "@/lib/docker-rules"
import type { ModelAlertRule } from "@/types"
import { expect, test, vi } from "vitest"

const send = vi.hoisted(() => vi.fn())
vi.mock("@/api/api", () => ({ FetcherMethod: { PATCH: "PATCH", POST: "POST" }, fetcher: send }))
const host = { id: 7, updated_at: "first", rules: [{ type: "cpu" }] } as ModelAlertRule
const docker = { ...host, id: 9, updated_at: "second", rules: [{type: "docker"}] } as ModelAlertRule

test("plain host, guarded edit and mixed delete keep their distinct wire contracts", async () => {
    await deleteSelection([host])([7])
    expect(send).toHaveBeenCalledWith("POST", "/api/v1/batch-delete/alert-rule", [7])
    await updateContainerRule(docker, docker)
    expect(send).toHaveBeenCalledWith("PATCH", "/api/v1/alert-rule/9?docker=1", {revision: "second", rule: docker})
    const remove = deleteSelection([host, docker])
    await expect(remove([9])).rejects.toThrow()
    await remove([7, 9])
    expect(send).toHaveBeenCalledWith("POST", "/api/v1/batch-delete/alert-rule?docker=1", {
        ids: [7, 9], revisions: {7: "first", 9: "second"},
    })
    expect(send).toHaveBeenCalledTimes(3)
})
