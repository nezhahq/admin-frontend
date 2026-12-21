import type { ModelRule } from "@/types"

export function ruleCoversServer(rule: ModelRule, serverID: string | number) {
    const listed = rule.ignore?.[serverID] === true
    return rule.cover === 1 ? listed : !listed
}

// Keep the editor's draft intact until the user saves the final scope.
export function withCoveredAdjustments(rule: ModelRule): ModelRule {
    if (!rule.cycle_adjustments || !rule.type.endsWith("_cycle")) return rule
    const covered = Object.entries(rule.cycle_adjustments).filter(
        ([id, adjustment]) => adjustment.bytes !== 0 && ruleCoversServer(rule, id),
    )
    return { ...rule, cycle_adjustments: covered.length ? Object.fromEntries(covered) : undefined }
}
