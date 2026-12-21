import { useServer } from "@/hooks/useServer"
import { ruleCoversServer } from "@/lib/alert-rule"
import type { ModelRule } from "@/types"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "./ui/button"
import { Input } from "./ui/input"

const bytesPerGiB = 1024 ** 3
type Adjustments = NonNullable<ModelRule["cycle_adjustments"]>

// Prefer the shortest decimal that maps back to exactly the same byte count.
function displayGiB(bytes: number) {
    const gib = bytes / bytesPerGiB
    for (let digits = 0; digits <= 10; digits++) {
        const rounded = Number(gib.toFixed(digits))
        if (Math.round(rounded * bytesPerGiB) === bytes) return rounded
    }
    return gib
}

export function CycleAdjustments({
    rule,
    onChange,
}: {
    rule: ModelRule
    onChange: (next: Adjustments) => void
}) {
    const { t } = useTranslation()
    const { servers = [] } = useServer()
    // Don't replace the user's input with a rounded byte conversion mid-keystroke.
    const [draft, setDraft] = useState<{ id: string; value: string; bytes: number }>()
    const adjustments = rule.cycle_adjustments ?? {}
    const candidates = servers.filter(({ id }) => !adjustments[id] && ruleCoversServer(rule, id))
    const names = new Map(servers.map(({ id, name }) => [String(id), name]))
    const serverLabel = (id: string) => (names.has(id) ? `${names.get(id)} (#${id})` : `#${id}`)
    const excluded = Object.keys(adjustments).filter(
        (id) => adjustments[id].bytes !== 0 && !ruleCoversServer(rule, id),
    )
    return (
        <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("CycleAdjustment")}</legend>
            <p className="text-xs text-muted-foreground">{t("CycleAdjustmentHint")}</p>
            {excluded.length > 0 && (
                <p role="status" className="break-words text-sm text-amber-700 dark:text-amber-300">
                    {t("CycleAdjustmentOutOfScope")} {excluded.map(serverLabel).join(", ")}
                </p>
            )}
            {Object.entries(adjustments).map(([id, adjustment]) => {
                if (!ruleCoversServer(rule, id)) return null
                const name = serverLabel(id)
                return (
                    <div key={id} className="flex gap-2 items-center">
                        <label className="flex flex-1 gap-2 items-center text-sm">
                            <span className="break-all flex-1">{name}</span>
                            <Input
                                type="number"
                                className="w-36"
                                aria-label={name}
                                step="any"
                                max={Number.MAX_SAFE_INTEGER / bytesPerGiB}
                                min={-Number.MAX_SAFE_INTEGER / bytesPerGiB}
                                placeholder="0"
                                value={
                                    draft?.id === id && draft.bytes === adjustment.bytes
                                        ? draft.value
                                        : adjustment.bytes
                                          ? displayGiB(adjustment.bytes)
                                          : ""
                                }
                                onBlur={() => setDraft(undefined)}
                                onChange={(event) => {
                                    const value = event.target.value
                                    const bytes = Math.round(Number(value) * bytesPerGiB)
                                    setDraft({ id, value, bytes })
                                    onChange({ ...adjustments, [id]: { bytes } })
                                }}
                            />
                        </label>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                                const next = { ...adjustments }
                                delete next[id]
                                onChange(next)
                            }}
                        >
                            {t("Delete")}
                        </Button>
                    </div>
                )
            })}
            <select
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                aria-label={t("CycleAdjustment")}
                value=""
                disabled={!candidates.length}
                onChange={(event) => {
                    const id = event.target.value
                    if (id) onChange({ ...adjustments, [id]: { bytes: 0 } })
                }}
            >
                <option value="" disabled>
                    {t("Add")} · {t("Server")}
                </option>
                {candidates.map(({ id, name }) => (
                    <option key={id} value={id}>
                        {name} (#{id})
                    </option>
                ))}
            </select>
        </fieldset>
    )
}
