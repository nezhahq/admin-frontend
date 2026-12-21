import { createAlertRule, updateAlertRule } from "@/api/alert-rule"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog"
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { IconButton } from "@/components/xui/icon-button"
import { useNotification } from "@/hooks/useNotfication"
import { withCoveredAdjustments } from "@/lib/alert-rule"
import { conv } from "@/lib/utils"
import { ModelAlertRule } from "@/types"
import { triggerModes } from "@/types"
import { zodResolver } from "@hookform/resolvers/zod"
import { useEffect, useRef, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { KeyedMutator } from "swr"
import { z } from "zod"

import { CycleAdjustments } from "./cycle-adjustments"
import { Combobox } from "./ui/combobox"
import { Textarea } from "./ui/textarea"

interface AlertRuleCardProps {
    data?: ModelAlertRule
    mutate: KeyedMutator<ModelAlertRule[]>
}

const cycleUnitSchema = z.enum(["hour", "day", "week", "month", "year"])

const ruleSchema = z.object({
    type: z.string(),
    min: z.number().optional(),
    max: z.number().optional(),
    cycle_start: z.string().optional(),
    cycle_adjustments: z
        .record(
            z.string().regex(/^[1-9]\d*$/),
            z.object({
                bytes: z.number().int().safe(),
                period_start: z.string().optional(),
            }),
        )
        .optional(),
    cycle_interval: z.number().optional(),
    cycle_unit: cycleUnitSchema.optional(),
    duration: z.number().optional(),
    cover: z.number().int().min(0).max(1),
    ignore: z.record(z.string(), z.boolean()).optional(),
    next_transfer_at: z.record(z.string(), z.string()).optional(),
    last_cycle_status: z.boolean().optional(),
})

const alertRuleFormSchema = z.object({
    name: z.string().min(1),
    rules_raw: z.string().refine(
        (val) => {
            try {
                JSON.parse(val)
                return true
            } catch {
                return false
            }
        },
        {
            message: "Invalid JSON string",
        },
    ),
    rules: z.array(ruleSchema),
    fail_trigger_tasks: z.array(z.number()),
    fail_trigger_tasks_raw: z.string(),
    recover_trigger_tasks: z.array(z.number()),
    recover_trigger_tasks_raw: z.string(),
    notification_group_id: z.coerce.number().int(),
    trigger_mode: z.coerce.number().int().min(0),
    enable: z.boolean().optional(),
})

type RuleSelection = z.output<typeof ruleSchema>["ignore"]

function RuleServerSelection({
    selection,
    onChange,
}: {
    selection: RuleSelection
    onChange: (selection: RuleSelection) => void
}) {
    const { t } = useTranslation()
    const input = useRef<HTMLTextAreaElement>(null)
    const [draft, setDraft] = useState<string>()
    // An advanced JSON edit can replace the selection while a draft is incomplete.
    useEffect(() => {
        setDraft(undefined)
        input.current?.setCustomValidity("")
    }, [selection])
    return (
        <Textarea
            ref={input}
            className="resize-y"
            value={draft ?? (selection ? JSON.stringify(selection) : "")}
            placeholder={t("AlertRules.IgnoreExample")}
            aria-invalid={draft !== undefined}
            onChange={(event) => {
                const text = event.target.value
                let next: RuleSelection
                try {
                    next = ruleSchema.shape.ignore.parse(text.trim() ? JSON.parse(text) : undefined)
                } catch {
                    setDraft(text)
                    event.target.setCustomValidity(t("InvalidRuleSettings"))
                    return
                }
                setDraft(undefined)
                event.target.setCustomValidity("")
                onChange(next)
            }}
        />
    )
}

export const AlertRuleCard: React.FC<AlertRuleCardProps> = ({ data, mutate }) => {
    const { t } = useTranslation()

    type AlertRuleEntry = z.output<typeof ruleSchema>
    type AlertRuleFormInput = z.input<typeof alertRuleFormSchema>
    type AlertRuleFormData = z.output<typeof alertRuleFormSchema>

    // 表单要显示的值。打开编辑弹窗时会用它重置表单（见 handleOpenChange）。
    const formValuesOf = (source: typeof data) =>
        source
            ? {
                  ...source,
                  rules_raw: JSON.stringify(source.rules),
                  fail_trigger_tasks_raw: conv.arrToStr(source.fail_trigger_tasks),
                  recover_trigger_tasks_raw: conv.arrToStr(source.recover_trigger_tasks),
              }
            : {
                  name: "",
                  rules_raw: "",
                  rules: [],
                  fail_trigger_tasks: [],
                  fail_trigger_tasks_raw: "",
                  recover_trigger_tasks: [],
                  recover_trigger_tasks_raw: "",
                  notification_group_id: 0,
                  trigger_mode: 0,
              }

    const form = useForm<AlertRuleFormInput, unknown, AlertRuleFormData>({
        resolver: zodResolver(alertRuleFormSchema),
        defaultValues: formValuesOf(data),
        resetOptions: {
            keepDefaultValues: false,
        },
    })

    const [open, setOpen] = useState(false)

    // 编辑弹窗每次打开都要用当前这一行的数据重置表单。表单的初始值只在组件挂载时
    // 读取一次，而这个组件会跨列表刷新一直存活：不重置的话，保存后再打开看到的
    // 还是修改前的旧值，直接保存就把新数据盖回去了。
    const handleOpenChange = (nextOpen: boolean) => {
        if (nextOpen && data) {
            form.reset(formValuesOf(data))
            setRulesUI(data.rules ?? [])
        }
        setOpen(nextOpen)
    }

    // 结构化规则编辑状态：从已有数据或 rules_raw 初始化
    const initialRules = (() => {
        try {
            if (data?.rules) return data.rules
            const raw = form.getValues("rules_raw")
            if (!raw) return []
            const parsed: unknown = JSON.parse(raw)
            return z.array(ruleSchema).parse(parsed)
        } catch {
            return []
        }
    })()
    const [rulesUI, setRulesUI] = useState<AlertRuleEntry[]>(initialRules)

    // 同步到 rules_raw（提交仍走 JSON 字符串）
    useEffect(() => {
        try {
            form.setValue("rules_raw", JSON.stringify(rulesUI), { shouldDirty: true })
        } catch {
            // ignore
        }
    }, [form, rulesUI])

    const rulesRaw = useWatch({ control: form.control, name: "rules_raw" })

    const onSubmit = async (values: AlertRuleFormData) => {
        const parsed = z.array(ruleSchema).safeParse(JSON.parse(values.rules_raw))
        if (!parsed.success) {
            toast(t("InvalidRuleSettings"))
            return
        }
        values.rules = parsed.data.map(withCoveredAdjustments)
        values.fail_trigger_tasks = conv.strToArr(values.fail_trigger_tasks_raw).map(Number)
        values.recover_trigger_tasks = conv.strToArr(values.recover_trigger_tasks_raw).map(Number)
        const requiredFields = { ...values }
        delete (requiredFields as Record<string, unknown>).rules_raw
        try {
            if (data?.id) {
                await updateAlertRule(data.id, requiredFields)
            } else {
                await createAlertRule(requiredFields)
            }
        } catch (e) {
            console.error(e)
            toast(t("Error"), {
                description: t("Results.UnExpectedError"),
            })
            return
        }
        setOpen(false)
        await mutate()
        form.reset()
    }

    const { notifierGroup } = useNotification()
    const ngroupList = notifierGroup?.map((ng) => ({
        value: `${ng.group.id}`,
        label: ng.group.name,
    })) || [{ value: "", label: "" }]

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger asChild>
                {data ? <IconButton variant="outline" icon="edit" /> : <IconButton icon="plus" />}
            </DialogTrigger>
            <DialogContent className="sm:max-w-xl">
                <ScrollArea className="max-h-[calc(100dvh-5rem)] p-3">
                    <div className="items-center mx-1">
                        <DialogHeader>
                            <DialogTitle>
                                {data ? t("EditAlertRule") : t("CreateAlertRule")}
                            </DialogTitle>
                            <DialogDescription />
                        </DialogHeader>
                        <Form {...form}>
                            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-2 my-2">
                                <FormField
                                    control={form.control}
                                    name="name"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("Name")}</FormLabel>
                                            <FormControl>
                                                <Input {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                {/* 结构化规则编辑器 */}
                                <FormItem>
                                    <FormLabel>{t("Rules")}</FormLabel>
                                    <div className="space-y-3">
                                        {rulesUI.map((r, idx) => {
                                            const isCycle =
                                                typeof r.type === "string" &&
                                                r.type.endsWith("_cycle")
                                            const isOffline = r.type === "offline"
                                            return (
                                                <div
                                                    key={idx}
                                                    className="rounded-md border p-3 space-y-2"
                                                >
                                                    {/* 类型选择 */}
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                        <div>
                                                            <Label className="text-sm">
                                                                {t("Type")}
                                                            </Label>
                                                            <Select
                                                                onValueChange={(val) => {
                                                                    const next = [...rulesUI]
                                                                    next[idx] = {
                                                                        ...next[idx],
                                                                        type: val,
                                                                    }
                                                                    if (val !== r.type)
                                                                        delete next[idx]
                                                                            .cycle_adjustments
                                                                    // 切换类型时，若不是周期型，清理周期字段
                                                                    if (!val.endsWith("_cycle")) {
                                                                        delete next[idx].cycle_start
                                                                        delete next[idx]
                                                                            .cycle_interval
                                                                        delete next[idx].cycle_unit
                                                                    }
                                                                    setRulesUI(next)
                                                                }}
                                                                defaultValue={r.type || ""}
                                                            >
                                                                <SelectTrigger>
                                                                    <SelectValue
                                                                        placeholder={t("Select")}
                                                                    />
                                                                </SelectTrigger>
                                                                <SelectContent>
                                                                    {/* 资源类 */}
                                                                    <SelectItem value="cpu">
                                                                        cpu
                                                                    </SelectItem>
                                                                    <SelectItem value="gpu">
                                                                        gpu
                                                                    </SelectItem>
                                                                    <SelectItem value="memory">
                                                                        memory
                                                                    </SelectItem>
                                                                    <SelectItem value="swap">
                                                                        swap
                                                                    </SelectItem>
                                                                    <SelectItem value="disk">
                                                                        disk
                                                                    </SelectItem>
                                                                    {/* 网络类 */}
                                                                    <SelectItem value="net_in_speed">
                                                                        net_in_speed
                                                                    </SelectItem>
                                                                    <SelectItem value="net_out_speed">
                                                                        net_out_speed
                                                                    </SelectItem>
                                                                    <SelectItem value="net_all_speed">
                                                                        net_all_speed
                                                                    </SelectItem>
                                                                    <SelectItem value="transfer_in">
                                                                        transfer_in
                                                                    </SelectItem>
                                                                    <SelectItem value="transfer_out">
                                                                        transfer_out
                                                                    </SelectItem>
                                                                    <SelectItem value="transfer_all">
                                                                        transfer_all
                                                                    </SelectItem>
                                                                    {/* 系统类 */}
                                                                    <SelectItem value="offline">
                                                                        offline
                                                                    </SelectItem>
                                                                    <SelectItem value="load1">
                                                                        load1
                                                                    </SelectItem>
                                                                    <SelectItem value="load5">
                                                                        load5
                                                                    </SelectItem>
                                                                    <SelectItem value="load15">
                                                                        load15
                                                                    </SelectItem>
                                                                    <SelectItem value="process_count">
                                                                        process_count
                                                                    </SelectItem>
                                                                    {/* 连接数 */}
                                                                    <SelectItem value="tcp_conn_count">
                                                                        tcp_conn_count
                                                                    </SelectItem>
                                                                    <SelectItem value="udp_conn_count">
                                                                        udp_conn_count
                                                                    </SelectItem>
                                                                    {/* 温度 */}
                                                                    <SelectItem value="temperature_max">
                                                                        temperature_max
                                                                    </SelectItem>
                                                                    {/* 特殊：周期流量 */}
                                                                    <SelectItem value="transfer_in_cycle">
                                                                        transfer_in_cycle
                                                                    </SelectItem>
                                                                    <SelectItem value="transfer_out_cycle">
                                                                        transfer_out_cycle
                                                                    </SelectItem>
                                                                    <SelectItem value="transfer_all_cycle">
                                                                        transfer_all_cycle
                                                                    </SelectItem>
                                                                </SelectContent>
                                                            </Select>
                                                        </div>
                                                        <div>
                                                            <Label className="text-sm">
                                                                duration
                                                            </Label>
                                                            <Input
                                                                type="number"
                                                                value={r.duration ?? ""}
                                                                onChange={(e) => {
                                                                    const next = [...rulesUI]
                                                                    next[idx] = {
                                                                        ...next[idx],
                                                                        duration: e.target.value
                                                                            ? Number(e.target.value)
                                                                            : undefined,
                                                                    }
                                                                    setRulesUI(next)
                                                                }}
                                                                placeholder="10"
                                                            />
                                                        </div>
                                                    </div>

                                                    {/* 阈值：offline 不需要 min/max */}
                                                    {!isOffline && (
                                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                            <div>
                                                                <Label className="text-sm">
                                                                    min
                                                                </Label>
                                                                <Input
                                                                    type="number"
                                                                    value={r.min ?? ""}
                                                                    onChange={(e) => {
                                                                        const next = [...rulesUI]
                                                                        next[idx] = {
                                                                            ...next[idx],
                                                                            min: e.target.value
                                                                                ? Number(
                                                                                      e.target
                                                                                          .value,
                                                                                  )
                                                                                : undefined,
                                                                        }
                                                                        setRulesUI(next)
                                                                    }}
                                                                    placeholder="0"
                                                                />
                                                            </div>
                                                            <div>
                                                                <Label className="text-sm">
                                                                    max
                                                                </Label>
                                                                <Input
                                                                    type="number"
                                                                    value={r.max ?? ""}
                                                                    onChange={(e) => {
                                                                        const next = [...rulesUI]
                                                                        next[idx] = {
                                                                            ...next[idx],
                                                                            max: e.target.value
                                                                                ? Number(
                                                                                      e.target
                                                                                          .value,
                                                                                  )
                                                                                : undefined,
                                                                        }
                                                                        setRulesUI(next)
                                                                    }}
                                                                    placeholder="100"
                                                                />
                                                            </div>
                                                        </div>
                                                    )}

                                                    {/* 覆盖/忽略 */}
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                        <div>
                                                            <Label className="text-sm">cover</Label>
                                                            <Select
                                                                onValueChange={(val) => {
                                                                    const next = [...rulesUI]
                                                                    next[idx] = {
                                                                        ...next[idx],
                                                                        cover: Number(val),
                                                                    }
                                                                    setRulesUI(next)
                                                                }}
                                                                value={String(r.cover)}
                                                            >
                                                                <SelectTrigger>
                                                                    <SelectValue />
                                                                </SelectTrigger>
                                                                <SelectContent>
                                                                    <SelectItem value="0">
                                                                        0（
                                                                        {t(
                                                                            "AlertRules.CoverAllServers",
                                                                        )}
                                                                        ）
                                                                    </SelectItem>
                                                                    <SelectItem value="1">
                                                                        1（
                                                                        {t(
                                                                            "AlertRules.IgnoreAllSelectSpecific",
                                                                        )}
                                                                        ）
                                                                    </SelectItem>
                                                                </SelectContent>
                                                            </Select>
                                                        </div>
                                                        <div>
                                                            <Label className="text-sm">
                                                                {t("AlertRules.IgnoreHint", {
                                                                    server: t("Server"),
                                                                })}
                                                            </Label>
                                                            <RuleServerSelection
                                                                selection={r.ignore}
                                                                onChange={(ignore) => {
                                                                    const next = [...rulesUI]
                                                                    next[idx] = { ...r, ignore }
                                                                    setRulesUI(next)
                                                                }}
                                                            />
                                                        </div>
                                                    </div>

                                                    {/* 周期型字段 */}
                                                    {isCycle && (
                                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                            <div className="sm:col-span-2">
                                                                <Label className="text-sm">
                                                                    cycle_start (RFC3339)
                                                                </Label>
                                                                <Input
                                                                    value={r.cycle_start ?? ""}
                                                                    onChange={(e) => {
                                                                        const next = [...rulesUI]
                                                                        next[idx] = {
                                                                            ...next[idx],
                                                                            cycle_start:
                                                                                e.target.value ||
                                                                                undefined,
                                                                        }
                                                                        setRulesUI(next)
                                                                    }}
                                                                    placeholder="2022-01-01T00:00:00+08:00"
                                                                />
                                                            </div>
                                                            <div>
                                                                <Label className="text-sm">
                                                                    cycle_interval
                                                                </Label>
                                                                <Input
                                                                    type="number"
                                                                    value={r.cycle_interval ?? ""}
                                                                    onChange={(e) => {
                                                                        const next = [...rulesUI]
                                                                        next[idx] = {
                                                                            ...next[idx],
                                                                            cycle_interval: e.target
                                                                                .value
                                                                                ? Number(
                                                                                      e.target
                                                                                          .value,
                                                                                  )
                                                                                : undefined,
                                                                        }
                                                                        setRulesUI(next)
                                                                    }}
                                                                    placeholder="1"
                                                                />
                                                            </div>
                                                            <div>
                                                                <Label className="text-sm">
                                                                    cycle_unit
                                                                </Label>
                                                                <Select
                                                                    onValueChange={(val) => {
                                                                        const next = [...rulesUI]
                                                                        next[idx] = {
                                                                            ...next[idx],
                                                                            cycle_unit:
                                                                                cycleUnitSchema.parse(
                                                                                    val,
                                                                                ),
                                                                        }
                                                                        setRulesUI(next)
                                                                    }}
                                                                    defaultValue={
                                                                        r.cycle_unit || "month"
                                                                    }
                                                                >
                                                                    <SelectTrigger>
                                                                        <SelectValue />
                                                                    </SelectTrigger>
                                                                    <SelectContent>
                                                                        <SelectItem value="hour">
                                                                            hour
                                                                        </SelectItem>
                                                                        <SelectItem value="day">
                                                                            day
                                                                        </SelectItem>
                                                                        <SelectItem value="week">
                                                                            week
                                                                        </SelectItem>
                                                                        <SelectItem value="month">
                                                                            month
                                                                        </SelectItem>
                                                                        <SelectItem value="year">
                                                                            year
                                                                        </SelectItem>
                                                                    </SelectContent>
                                                                </Select>
                                                            </div>
                                                        </div>
                                                    )}

                                                    {isCycle && (
                                                        <CycleAdjustments
                                                            rule={r}
                                                            onChange={(cycle_adjustments) => {
                                                                const next = [...rulesUI]
                                                                next[idx] = {
                                                                    ...r,
                                                                    cycle_adjustments,
                                                                }
                                                                setRulesUI(next)
                                                            }}
                                                        />
                                                    )}
                                                    <div className="flex justify-between">
                                                        <Button
                                                            type="button"
                                                            variant="secondary"
                                                            onClick={() => {
                                                                const next = [...rulesUI]
                                                                next.splice(idx, 1)
                                                                setRulesUI(next)
                                                            }}
                                                        >
                                                            {t("Delete")}
                                                        </Button>
                                                        {/* 占位以对齐 */}
                                                        <span />
                                                    </div>
                                                </div>
                                            )
                                        })}
                                        <div className="flex items-center gap-2">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                onClick={() => {
                                                    setRulesUI([
                                                        ...rulesUI,
                                                        { type: "", cover: 0, duration: 10 },
                                                    ])
                                                }}
                                            >
                                                {t("Add")}
                                            </Button>
                                        </div>
                                    </div>

                                    {/* 高级：直接编辑 JSON（与结构化编辑器同步） */}
                                    <FormLabel className="mt-3">{t("AdvancedJSON")}</FormLabel>
                                    <FormControl>
                                        <Textarea
                                            className="resize-y"
                                            value={rulesRaw}
                                            onChange={(e) => {
                                                // 同步到结构化编辑器
                                                form.setValue("rules_raw", e.target.value, {
                                                    shouldDirty: true,
                                                })
                                                try {
                                                    const parsed = z
                                                        .array(ruleSchema)
                                                        .safeParse(JSON.parse(e.target.value))
                                                    if (parsed.success) setRulesUI(parsed.data)
                                                } catch {
                                                    // ignore invalid
                                                }
                                            }}
                                        />
                                    </FormControl>
                                </FormItem>
                                <FormField
                                    control={form.control}
                                    name="notification_group_id"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("NotifierGroup")}</FormLabel>
                                            <FormControl>
                                                <Combobox
                                                    placeholder={t("Search")}
                                                    options={ngroupList}
                                                    onValueChange={field.onChange}
                                                    defaultValue={String(field.value ?? "")}
                                                />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="trigger_mode"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("TriggerMode")}</FormLabel>
                                            <Select
                                                onValueChange={field.onChange}
                                                defaultValue={`${field.value}`}
                                            >
                                                <FormControl>
                                                    <SelectTrigger>
                                                        <SelectValue />
                                                    </SelectTrigger>
                                                </FormControl>
                                                <SelectContent>
                                                    {Object.entries(triggerModes).map(([k, v]) => (
                                                        <SelectItem key={k} value={k}>
                                                            {v}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="fail_trigger_tasks_raw"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {t("TasksToTriggerOnAlert") +
                                                    t("SeparateWithComma")}
                                            </FormLabel>
                                            <FormControl>
                                                <Input placeholder="1,2,3" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="recover_trigger_tasks_raw"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {t("TasksToTriggerAfterRecovery") +
                                                    t("SeparateWithComma")}
                                            </FormLabel>
                                            <FormControl>
                                                <Input placeholder="1,2,3" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="enable"
                                    render={({ field }) => (
                                        <FormItem className="flex items-center space-x-2">
                                            <FormControl>
                                                <div className="flex items-center gap-2">
                                                    <Checkbox
                                                        checked={field.value}
                                                        onCheckedChange={field.onChange}
                                                    />
                                                    <Label className="text-sm">{t("Enable")}</Label>
                                                </div>
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <DialogFooter className="justify-end">
                                    <DialogClose asChild>
                                        <Button type="button" className="my-2" variant="secondary">
                                            {t("Close")}
                                        </Button>
                                    </DialogClose>
                                    <Button type="submit" className="my-2">
                                        {t("Confirm")}
                                    </Button>
                                </DialogFooter>
                            </form>
                        </Form>
                    </div>
                </ScrollArea>
            </DialogContent>
        </Dialog>
    )
}
