import { deleteAlertRules } from "@/api/alert-rule"
import { FetcherMethod, fetcher } from "@/api/api"
import type { ModelAlertRule, ModelAlertRuleForm } from "@/types"

export const alertList = "/api/v1/alert-rule?docker=1"

export function updateContainerRule(row: ModelAlertRule, rule: ModelAlertRuleForm) {
    return fetcher<void>(FetcherMethod.PATCH, `/api/v1/alert-rule/${row.id}?docker=1`, {
        revision: row.updated_at,
        rule,
    })
}

// Bind the entire selection, including host rows in a mixed confirmation.
// An older backend only accepts a bare array, so cannot silently ignore revisions.
export function deleteSelection(rows: ModelAlertRule[]) {
    if (!rows.some(row => row.rules?.some(rule => rule.type === "docker"))) return deleteAlertRules
    return async (ids: number[]) => {
        const selected = rows.map(row => row.id)
        if (ids.length !== selected.length || ids.some((id, i) => id !== selected[i]))
            throw new Error("Selection changed")
        await fetcher<void>(FetcherMethod.POST, "/api/v1/batch-delete/alert-rule?docker=1", {
            ids,
            revisions: Object.fromEntries(rows.map(row => [row.id, row.updated_at])),
        })
    }
}
