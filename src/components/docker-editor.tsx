import { createFM } from "@/api/fm"
import { type Field, type Values, mountMode, mountPath, readDraft } from "@/lib/docker-edit"
import { ArrowRight, Eye, EyeOff, FolderOpen, Plus, X } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { FMComponent } from "./fm"
import { Button } from "./ui/button"
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "./ui/dialog"
import { Input } from "./ui/input"
import { Textarea } from "./ui/textarea"

type Props = {
    host: number
    service?: string
    workDir?: string
    compose: boolean
    text: string
    change: (text: string, valid: boolean) => void
}
const selectStyle = "h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
const lists = {
    ports: ["", "", "", "tcp"],
    environment: ["", ""],
    volumes: ["", "", "", "relative"],
}
const choices = {
    network_mode: ["bridge", "host", "none"],
    restart: ["no", "always", "unless-stopped", "on-failure"],
}

function visual(text: string, service?: string) {
    try {
        return readDraft(text, service)
    } catch {
        return
    }
}

export function DockerEditor({ host, service, workDir, compose, text, change }: Props) {
    const baseDir = compose && workDir?.startsWith("/") ? workDir : undefined
    const pathType = ([source, , , emptyMode]: string[]) =>
        source ? mountMode(source) : emptyMode || "relative"
    const { t } = useTranslation()
    const l = (k: string) => t("Docker.op." + k)
    const [base, setBase] = useState(text)
    const [form, setForm] = useState(() =>
        compose && !service ? undefined : visual(text, service),
    )
    const [reveal, show] = useState(false)
    const [picker, pick] = useState<{ url: string; row: string[] }>()
    const [loading, wait] = useState(false)
    const values = form?.values
    const labels = {
        container_name: t("Docker.containerFilter"),
        image: t("Docker.image"),
        network_mode: t("Docker.network"),
        restart: l("policy"),
        ports: t("Docker.bindings"),
        environment: l("env"),
        volumes: l("mounts"),
    }
    const invalidRunPath = (rows: string[][]) =>
        !compose && rows.some(([src]) => src && !src.startsWith("/") && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(src))
    const update = (key: Field, rows: string[][]) => {
        if (!form) return
        const next: Values = { ...form.values, [key]: rows }
        const changed = form.changes(next)
        // Compose resolves untouched fields. A policy-only Run edit skips recreation.
        const check = (field: Field) => compose ? changed.includes(field) : changed.some(k => k !== "restart")
        const valid =
            (!check("environment") || (
                !next.environment.some(([k]) => !k || k.includes("=")) &&
                new Set(next.environment.map(([k]) => k)).size === next.environment.length
            )) &&
            (!check("ports") || next.ports.every(([, port, target]) =>
                [port, target].every((p) => /^\d+$/.test(p) && +p > 0 && +p <= 65535),
            )) &&
            !invalidRunPath(next.volumes) &&
            (!check("volumes") || next.volumes.every(
                ([a, b]) => a && b.startsWith("/") && !a.includes(":") && !b.includes(":"),
            )) &&
            (compose || (!!next.container_name[0][0] && !!next.image[0][0]))
        setForm({ ...form, values: next })
        try {
            change(form.write(next, changed), valid)
        } catch {
            setForm(undefined)
            toast.error(l("rawOnly"))
        }
    }
    const set = (key: Field, i: number, j: number, v: string) => {
        if (!values) return
        const rows = [...values[key]]
        rows[i] = [...rows[i]]
        rows[i][j] = v
        update(key, rows)
    }
    const browse = async (row: string[]) => {
        wait(true)
        try {
            const { session_id } = await createFM(String(host))
            if (!session_id) throw new Error()
            pick({ url: "/api/v1/ws/file/" + session_id, row })
        } catch {
            toast.error(l("browseFailed"))
        } finally {
            wait(false)
        }
    }
    const index = picker && values ? values.volumes.indexOf(picker.row) : -1
    if (picker && values && index >= 0)
        return (
            <Dialog open onOpenChange={open=>{if(!open)pick(undefined)}}>
                <DialogContent className="max-h-[90dvh] max-w-[620px] grid-cols-[minmax(0,1fr)] overflow-y-auto">
                    <DialogTitle>{l("browse")}</DialogTitle>
                    <DialogDescription>{labels.volumes} · #{host}</DialogDescription>
                <FMComponent
                    wsUrl={picker.url}
                    className="space-y-3"
                    onPick={(path) => {
                        pick(undefined)
                        if (!path.startsWith("/")) return toast.error(l("browseFailed"))
                        const relative = pathType(values.volumes[index]) !== "absolute"
                        const source = baseDir && relative ? mountPath(baseDir, path, true) : path
                        set("volumes", index, 0, compose ? source.replace(/\$/g, () => "$$") : source)
                    }}
                />
                </DialogContent>
            </Dialog>
        )
    const hint = <span className="text-xs font-normal text-muted-foreground">{l("rawOnly")}</span>
    return (
        <div className="min-w-0 space-y-4">
            <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
                {[true, false].map((tab) => (
                    <Button
                        size="sm"
                        key={String(tab)}
                        variant={tab === !!form ? "outline" : "ghost"}
                        className="h-8 grow"
                        aria-pressed={tab === !!form}
                        disabled={tab && compose && !service}
                        onClick={() => {
                            if (tab === !!form) return
                            const next = tab ? visual(text, service) : undefined
                            if (tab && !next) return toast.error(l("rawOnly"))
                            setBase(text)
                            setForm(next)
                            show(false)
                        }}
                    >
                        {tab ? l("visual") : compose ? l("yaml") : "JSON"}
                    </Button>
                ))}
            </div>
            {!values || !form ? (
                <>
                    <p className="text-xs text-muted-foreground">{l("secrets")}</p>
                    <Textarea
                        aria-label={compose ? "Compose YAML" : "Docker Run JSON"}
                        wrap="off"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        autoCapitalize="off"
                        translate="no"
                        className="h-[36dvh] min-w-0 font-mono text-sm"
                        value={text}
                        onChange={(e) =>
                            change(
                                base.includes("\r\n")
                                    ? e.target.value.replace(/\n/g, "\r\n")
                                    : e.target.value,
                                true,
                            )
                        }
                    />
                </>
            ) : (
                <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {(["container_name", "image", "network_mode", "restart"] as const).map(
                            (k) => {
                                const v = values[k][0][0]
                                return (
                                    <label
                                        key={k}
                                        className="grid min-w-0 gap-1.5 text-xs font-medium"
                                    >
                                        {labels[k]}
                                        {form.locked.has(k) ? (
                                            hint
                                        ) : k === "network_mode" || k === "restart" ? (
                                            <select
                                                className={selectStyle}
                                                value={v}
                                                onChange={(e) => set(k, 0, 0, e.target.value)}
                                            >
                                                {Array.from(
                                                    new Set([
                                                        ...(compose ? [""] : []),
                                                        ...choices[k],
                                                        v,
                                                    ]),
                                                ).map((opt) => (
                                                    <option key={opt} value={opt}>
                                                        {opt || l("auto")}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <Input
                                                className="h-9 min-w-0"
                                                autoComplete="off"
                                                placeholder={
                                                    k === "image" ? "nginx:alpine" : l("auto")
                                                }
                                                value={v}
                                                onChange={(e) => set(k, 0, 0, e.target.value)}
                                            />
                                        )}
                                    </label>
                                )
                            },
                        )}
                    </div>
                    {(Object.keys(lists) as (keyof typeof lists)[]).map((k) => (
                        <section key={k} className="space-y-2 border-t pt-2">
                            <div className="flex items-center gap-2">
                                <strong className="mr-auto text-sm font-medium">{labels[k]}</strong>
                                {form.locked.has(k) ? (
                                    hint
                                ) : (
                                    <>
                                        {k === "environment" && values[k].length > 0 && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2"
                                                aria-label={l("reveal")}
                                                aria-pressed={reveal}
                                                onClick={() => show(!reveal)}
                                            >
                                                {reveal ? <EyeOff /> : <Eye />}
                                            </Button>
                                        )}
                                        <Button
                                            className="h-7 px-2 text-xs"
                                            variant="ghost"
                                            size="sm"
                                            aria-label={l("add") + labels[k]}
                                            onClick={() => update(k, [...values[k], [...lists[k]]])}
                                        >
                                            <Plus />
                                            {l("add")}
                                        </Button>
                                    </>
                                )}
                            </div>
                            {!form.locked.has(k) && values[k].length > 0 && k !== "environment" && (
                                <p className="text-xs text-muted-foreground">
                                    {k === "ports"
                                        ? l("ip") +
                                          " · " +
                                          l("hostPort") +
                                          " → " +
                                          l("targetPort") +
                                          " · " +
                                          l("protocol")
                                        : l("hostPath") + " → " + l("targetPath")}
                                </p>
                            )}
                            {!form.locked.has(k) &&
                                values[k].map((row, i) => {
                                    const mode = k === "volumes" && baseDir && pathType(row)
                                    const input = (
                                        j: number,
                                        title: string,
                                        placeholder: string,
                                        secret = false,
                                    ) => (
                                        <Input
                                            type={secret && !reveal ? "password" : "text"}
                                            autoComplete="off"
                                            aria-label={l(title)}
                                            className="h-9 min-w-0 px-2 text-xs"
                                            placeholder={placeholder}
                                            value={row[j]}
                                            onChange={(e) => set(k, i, j, e.target.value)}
                                        />
                                    )
                                    return (
                                        <div key={i} className="flex items-center gap-1.5">
                                            {k === "ports" ? (
                                                <div className="grid min-w-0 grow grid-cols-[1fr_auto_1fr_auto] items-center gap-1 sm:grid-cols-[1.4fr_1fr_auto_1fr_auto]">
                                                    <div className="max-sm:col-span-4">
                                                        {input(0, "ip", l("allIPs"))}
                                                    </div>
                                                    {input(1, "hostPort", l("hostPort"))}
                                                    <ArrowRight className="size-3 text-muted-foreground" />
                                                    {input(2, "targetPort", l("targetPort"))}
                                                    <select
                                                        aria-label={l("protocol")}
                                                        className={selectStyle}
                                                        value={row[3]}
                                                        onChange={(e) =>
                                                            set(k, i, 3, e.target.value)
                                                        }
                                                    >
                                                        <option value="tcp">TCP</option>
                                                        <option value="udp">UDP</option>
                                                    </select>
                                                </div>
                                            ) : k === "environment" ? (
                                                <>
                                                    {input(0, "key", "KEY")}
                                                    {input(1, "value", l("value"), true)}
                                                </>
                                            ) : (
                                                <>
                                                    <div className="grid min-w-0 grow grid-cols-[1fr_auto] items-center gap-1 sm:grid-cols-[1.5fr_auto_1fr_auto]">
                                                        <div className="flex min-w-0 items-center gap-1">
                                                            {mode && baseDir && (
                                                                <select
                                                                    aria-label={l("pathType")}
                                                                    className={selectStyle + " shrink-0 px-1 text-xs"}
                                                                    value={mode}
                                                                    title={baseDir}
                                                                    onChange={(e) => {
                                                                        const next = e.target.value
                                                                        if (!row[0]) set(k, i, 3, next)
                                                                        else set(k, i, 0, mountPath(baseDir, row[0], next === "relative"))
                                                                    }}
                                                                >
                                                                    <option value="relative">{l("relative")}</option>
                                                                    <option value="absolute">{l("absolute")}</option>
                                                                </select>
                                                            )}
                                                            {input(0, "hostPath", l("hostPath"))}
                                                        </div>
                                                        <Button
                                                            variant="outline"
                                                            size="icon"
                                                            className="size-9"
                                                            disabled={loading}
                                                            aria-label={l("browse")}
                                                            title={l("browse")}
                                                            onClick={() => browse(row)}
                                                        >
                                                            <FolderOpen />
                                                        </Button>
                                                        {input(1, "targetPath", l("targetPath"))}
                                                        <label className="flex items-center gap-1 whitespace-nowrap text-xs">
                                                            <input
                                                                type="checkbox"
                                                                checked={row[2] === "ro"}
                                                                onChange={(e) =>
                                                                    set(
                                                                        k,
                                                                        i,
                                                                        2,
                                                                        e.target.checked
                                                                            ? "ro"
                                                                            : "",
                                                                    )
                                                                }
                                                            />
                                                            {l("ro")}
                                                        </label>
                                                    </div>
                                                </>
                                            )}
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="size-7 shrink-0 text-muted-foreground"
                                                aria-label={l("remove") + labels[k]}
                                                onClick={() =>
                                                    update(
                                                        k,
                                                        values[k].filter((_, n) => n !== i),
                                                    )
                                                }
                                            >
                                                <X />
                                            </Button>
                                        </div>
                                    )
                                })}
                            {k === "volumes" && invalidRunPath(values.volumes) && (
                                <p className="text-xs text-destructive">{l("absoluteOnly")}</p>
                            )}
                        </section>
                    ))}
                </>
            )}
        </div>
    )
}
