import { AlertRuleCard } from "@/components/alert-rule"
import { CycleAdjustments } from "@/components/cycle-adjustments"
import type { ModelAlertRule, ModelRule } from "@/types"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

const api = vi.hoisted(() => ({ createAlertRule: vi.fn(), updateAlertRule: vi.fn() }))
vi.mock("@/api/alert-rule", () => api)
vi.mock("@/hooks/useNotfication", () => ({ useNotification: () => ({ notifierGroup: [] }) }))
vi.mock("@/hooks/useServer", () => ({
    useServer: () => ({
        servers: [
            { id: 1, name: "edge" },
            { id: 2, name: "db" },
            { id: 3, name: "app" },
        ],
    }),
}))
vi.mock("react-i18next", () => ({
    initReactI18next: { type: "3rdParty", init: () => undefined },
    useTranslation: () => ({ t: (key: string) => key }),
}))
afterEach(() => {
    cleanup()
    vi.clearAllMocks()
})
test("only covered servers can be added and signed adjustments are stored in bytes", () => {
    const rule: ModelRule = {
        type: "transfer_all_cycle",
        cover: 1,
        ignore: { "1": true, "3": true },
        cycle_adjustments: { "1": { bytes: 1024 ** 3, period_start: "2025-01-01T00:00:00Z" } },
    }
    const change = vi.fn()
    const { rerender } = render(<CycleAdjustments rule={rule} onChange={change} />)
    expect(screen.queryByRole("option", { name: "db (#2)" })).toBeNull()
    expect(screen.getByRole("option", { name: "app (#3)" })).toBeTruthy()
    const input = screen.getByLabelText("edge (#1)") as HTMLInputElement
    expect(input.value).toBe("1")
    fireEvent.change(input, { target: { value: "-0.5" } })
    expect(change).toHaveBeenLastCalledWith({ "1": { bytes: -536870912 } })
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "3" } })
    expect(change).toHaveBeenLastCalledWith({ ...rule.cycle_adjustments, "3": { bytes: 0 } })
    fireEvent.click(screen.getByText("Delete"))
    expect(change).toHaveBeenLastCalledWith({})
    rerender(
        <CycleAdjustments rule={{ ...rule, cover: 0, ignore: { "3": true } }} onChange={change} />,
    )
    expect(screen.getByRole("option", { name: "db (#2)" })).toBeTruthy()
    expect(screen.queryByRole("option", { name: "app (#3)" })).toBeNull()
})

test("keeps signed decimal input stable while the parent stores whole bytes", () => {
    const change = vi.fn()
    const original: ModelRule = {
        type: "transfer_all_cycle",
        cover: 0,
        cycle_adjustments: { "1": { bytes: 0 } },
    }
    const { rerender } = render(<CycleAdjustments rule={original} onChange={change} />)
    const input = screen.getByLabelText("edge (#1)") as HTMLInputElement
    for (const value of ["0", "0.1", "0.12", "0.125", "-0.3", "-0.30", "-0.305", ""]) {
        fireEvent.change(input, { target: { value } })
        const bytes = Math.round(Number(value) * 1024 ** 3)
        expect(change).toHaveBeenLastCalledWith({ "1": { bytes } })
        rerender(
            <CycleAdjustments
                rule={{ ...original, cycle_adjustments: { "1": { bytes } } }}
                onChange={change}
            />,
        )
        expect(input.value).toBe(value)
    }
    fireEvent.blur(input)
    for (const [bytes, expected] of [
        [107374182, "0.1"],
        [-322122547, "-0.3"],
        [1, "0.000000001"],
        [Number.MAX_SAFE_INTEGER, String(Number.MAX_SAFE_INTEGER / 1024 ** 3)],
    ] as const) {
        rerender(
            <CycleAdjustments
                rule={{ ...original, cycle_adjustments: { "1": { bytes } } }}
                onChange={change}
            />,
        )
        expect(Number(input.value)).toBe(Number(expected))
        expect(Math.round(Number(input.value) * 1024 ** 3)).toBe(bytes)
    }
})

const period = "2025-01-01T00:00:00Z"
const usage: ModelRule = {
    type: "transfer_all_cycle",
    cover: 0,
    cycle_start: period,
    cycle_unit: "month",
    cycle_interval: 1,
    cycle_adjustments: {
        "1": { bytes: 1024 ** 3, period_start: period },
        "2": { bytes: -512, period_start: period },
    },
}
function editAlert() {
    const data: ModelAlertRule = {
        id: 12,
        name: "Traffic",
        created_at: period,
        updated_at: period,
        enable: true,
        rules: [usage],
        notification_group_id: 0,
        trigger_mode: 0,
        fail_trigger_tasks: [],
        recover_trigger_tasks: [],
    }
    const mutate = vi.fn()
    render(<AlertRuleCard data={data} mutate={mutate} />)
    fireEvent.click(screen.getByRole("button"))
    return {
        selection: screen.getByPlaceholderText("AlertRules.IgnoreExample") as HTMLTextAreaElement,
        submit: async () => {
            fireEvent.click(screen.getByText("Confirm"))
            await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
            expect(api.createAlertRule).not.toHaveBeenCalled()
            expect(api.updateAlertRule).toHaveBeenCalledTimes(1)
            const [id, body] = api.updateAlertRule.mock.calls[0]
            expect(id).toBe(data.id)
            expect(body).not.toHaveProperty("rules_raw")
            return body.rules
        },
    }
}

test("excluding a server warns before saving, preserves drafts and submits only covered adjustments", async () => {
    const { selection, submit } = editAlert()
    const setSelection = (value: string) => fireEvent.change(selection, { target: { value } })
    fireEvent.change(screen.getByLabelText("edge (#1)"), { target: { value: "-0.5" } })
    for (const partial of ["{", '{"1":', '{"1":"true"}']) {
        setSelection(partial)
        expect(selection.value).toBe(partial)
        expect(selection.checkValidity()).toBe(false)
        fireEvent.click(screen.getByText("Confirm"))
        expect(api.updateAlertRule).not.toHaveBeenCalled()
    }
    setSelection('{"1":true}')
    expect(selection.checkValidity()).toBe(true)
    expect(screen.getByRole("status").textContent).toContain("CycleAdjustmentOutOfScope edge (#1)")
    expect(screen.queryByLabelText("edge (#1)")).toBeNull()
    expect(screen.getByLabelText("db (#2)")).toBeTruthy()
    setSelection("")
    expect(screen.queryByRole("status")).toBeNull()
    expect((screen.getByLabelText("edge (#1)") as HTMLInputElement).value).toBe("-0.5")
    setSelection('{"1":true,"2":false}')
    expect(await submit()).toEqual([
        {
            ...usage,
            ignore: { "1": true, "2": false },
            cycle_adjustments: { "2": { bytes: -512, period_start: period } },
        },
    ])
    expect(usage.cycle_adjustments?.["1"].bytes).toBe(1024 ** 3)
})

test("advanced JSON scope changes clear all excluded adjustments and retain the other rules", async () => {
    const { selection, submit } = editAlert()
    const advanced = screen.getByDisplayValue(JSON.stringify([usage]))
    const selected = {
        ...usage,
        cover: 1,
        ignore: { "3": true },
        cycle_adjustments: { ...usage.cycle_adjustments, "3": { bytes: 0 } },
    }
    const offline = { type: "offline", cover: 0, duration: 10 }
    fireEvent.change(advanced, { target: { value: JSON.stringify([selected, offline]) } })
    expect(selection.value).toBe('{"3":true}')
    expect(screen.getByRole("status").textContent).toContain("edge (#1), db (#2)")
    expect(screen.getByLabelText("app (#3)")).toBeTruthy()
    const submitted = await submit()
    expect(submitted).toEqual([{ ...selected, cycle_adjustments: undefined }, offline])
    expect(JSON.parse(JSON.stringify(submitted))[0]).not.toHaveProperty("cycle_adjustments")
})
