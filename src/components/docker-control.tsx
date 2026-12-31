import { ArrowRightLeft, ChevronRight, Play, Repeat2, RotateCcw, Square, Trash2 } from "lucide-react"
import { invalidateDockerViews, watchDockerViews } from "@/lib/docker-keys"
import { FetcherMethod, fetcher } from "@/api/api"
import { dockerRequest } from "@/lib/docker-inventory"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/hooks/useAuth"
import { currentHealth, type Container, type NodeView } from "@/hooks/useDockerFleet"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import useSWR from "swr"

export function Visibility() {
    const { t } = useTranslation()
    const { profile } = useAuth()
    const { data, mutate } = useSWR<{ config: { docker_visibility?: string } }>("/api/v1/setting", null)
    const [busy, set] = useState(false)
    if (profile?.role !== 0 || !data?.config?.docker_visibility) return null
    return <label className="my-3 flex flex-wrap items-center gap-2 text-sm">{t("Docker.visibility")}
        <select className="rounded-md border bg-background p-2" disabled={busy} value={data.config.docker_visibility} onChange={async e => {
            const mode = e.target.value
            if (mode === "public" && !window.confirm(t("Docker.publish"))) return
            set(true)
            try {
                await fetcher(FetcherMethod.PATCH, "/api/v1/docker/visibility", { mode })
                invalidateDockerViews()
                await mutate()
            } catch { toast.error(t("Error")) } finally { set(false) }
        }}>{["hidden","authorized","public"].map(k => <option key={k} value={k}>{t("Docker." + k)}</option>)}</select>
    </label>
}

type Reply = { code: string; reason?: string; token?: string; before?: string; after?: string; replicas?: number }
type Source = { file: number; files: string[]; revision: string; yaml: string; original: string }
const bytes = (text: string) => new TextEncoder().encode(text).length
function secureOrigin() {
    return location.protocol === "https:" || location.protocol === "http:" &&
        (location.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(location.hostname))
}

const composeReasons = new Set([
    "compose_labels", "compose_path", "compose_mismatch",
    "compose_yaml", "compose_cli", "compose_unsafe",
])
const edits = { port: ArrowRightLeft, policy: Repeat2 }
const minPort = 1024, maxPort = 65535

type Target = { host: NodeView; row: Container }
type Receipt = { seq: number; node: number; target: string; action: string; code: string }
export type RegisterConfirmation = (target: Target, action: string) => ((code: string) => void) | undefined

// Confirmations outlive their dialogs. Never retain a token, form, or full row.
// A missing node after an authorized refresh revokes its receipts permanently.
export function useControlReceipts(nodes: NodeView[] | null | undefined) {
    const { profile } = useAuth()
    const { t } = useTranslation()
    const seq = useRef(0)
    const [items, setItems] = useState<Receipt[]>([])
    useEffect(() => watchDockerViews(() => setItems([]), () => {}), [])
    const allowed = useCallback((node: number) =>
        profile?.role === 0 && nodes?.some(n => n.id === node && n.manage === true && n.status === "ready"),
        [nodes, profile?.role])
    useEffect(() => {
        if (document.hidden) return
        setItems(old => {
            const next = old.filter(r => allowed(r.node))
            return next.length === old.length ? old : next
        })
    }, [allowed])
    const register: RegisterConfirmation = ({ host, row }, action) => {
        if (!allowed(host.id) || document.hidden || items.some(r => !r.code && r.node === host.id) ||
            items.filter(r => !r.code).length >= 8) return
        const receipt = { seq: ++seq.current, node: host.id, target: row.id.slice(0, 12), action, code: "" }
        setItems(old => [receipt, ...old.filter(r => !r.code)])
        return code => setItems(old => old.map(r => r === receipt ? { ...r, code } : r))
    }
    const notices = !document.hidden && items.filter(r => allowed(r.node)).map(r =>
        <div key={r.seq} role="status" className="flex items-center gap-2 rounded-md border p-2 text-sm">
            <span className="grow break-all">#{r.node} · {r.target} · {t("Docker.op." + r.action)} · {r.code ? t("Docker.op." + r.code) : t("Loading")}</span>
            {r.code && <Button size="sm" variant="ghost" onClick={() => setItems(old => old.filter(x => x.seq !== r.seq))}>{t("Close")}</Button>}
        </div>)
    return { register, notices }
}

function outcome(code: string) {
    return ["done", "reverted", "refused", "conflict", "uncertain"].includes(code) ? code : "uncertain"
}

function readOnlyReason({ host, row }: Target, role?: number) {
    if (role !== 0) return "needAdmin"
    if (host.manage !== true || host.status !== "ready") return "disabled"
    if (!row.compose) return lifecycleReason(row)
}

function lifecycleReason(row: Container) {
    if (!["running", "exited"].includes(row.state)) return "wrongState"
}

// The Agent identifies a binding by host port. Group dual-stack addresses
// only when they point to the same container port and protocol.
function hostPorts(row: Container) {
    if (row.state !== "running" || !["bridge", "default"].includes(row.network_mode ?? "") || !Array.isArray(row.ports)) return []
    const ports = row.ports.filter(p => p.PublicPort)
    return [...new Set(ports.map(p => p.PublicPort!))].flatMap(port => {
        const group = ports.filter(p => p.PublicPort === port)
        const { PrivatePort, Type } = group[0]
        if (!["tcp", "udp"].includes(Type) || group.some(p => p.PrivatePort !== PrivatePort || p.Type !== Type)) return []
        const addresses = group.map(p => p.IP?.includes(":") ? "[" + p.IP + "]" : p.IP || "*")
        return [{ port, addresses, target: PrivatePort + "/" + Type }]
    })
}

export function canManage(target: Target, role?: number) {
    return !readOnlyReason(target, role)
}

export function Controls({ host, row, children, register }: Target & { children: ReactNode; register?: RegisterConfirmation }) {
    const { t } = useTranslation()
    const { profile } = useAuth()
    const label = (k: string) => t("Docker.op." + k)
    const reason = readOnlyReason({ host, row }, profile?.role)
    const health = currentHealth(row)
    const editBlocked = !row.compose && !!health && health !== "healthy"
    const running = row.state === "running"
    const lifecycle = !lifecycleReason(row)
    const ports = hostPorts(row)
    const portSignature = JSON.stringify(ports)
    const [selected, select] = useState<number>()
    const binding = selected ? ports.find(p => p.port === selected) : ports[0]
    const [action, choose] = useState("")
    const [value, change] = useState("")
    const [source, setSource] = useState<Source>()
    const [confirm, type] = useState("")
    const [busy, setBusy] = useState(false) // Disable repeat confirmation while a result is pending.
    const [reply, show] = useState<Reply>()
    const [seconds, tick] = useState(0)
    const until = useRef(0)
    const request = useRef(0)
    const pending = useRef<AbortController | null>(null)
    const preview = reply?.code === "preview"
    const compose = action === "compose"
    const port = action === "port"
    const edit = port || action === "policy"
    const deleting = action === "delete"
    const direct = ["start", "stop", "restart"].includes(action)
    const executing = preview || direct
    const valid = compose ? source?.yaml && bytes(source.yaml) <= 65536 : !edit || !editBlocked && (port
        ? binding && /^\d+$/.test(value) && Number(value) >= minPort && Number(value) <= maxPort && Number(value) !== binding.port
        : !!value)

    function finish(code: string) {
        setSource(undefined)
        show({ code })
    }
    function cancel() {
        request.current++
        pending.current?.abort()
    }
    function reset() {
        cancel()
        setSource(undefined)
        setBusy(false)
        show(undefined)
        type("")
        select(undefined)
        choose("")
        change("")
    }
    useEffect(() => {
        reset()
        const close = watchDockerViews(reset, () => {})
        document.addEventListener("visibilitychange", reset)
        return () => {
            cancel()
            close()
            document.removeEventListener("visibilitychange", reset)
        }
    }, [reason, profile?.id, host.id, row.id, editBlocked, row.state, row.compose, portSignature])
    useEffect(() => {
        if (!preview || busy) return
        const timer = window.setInterval(() => {
            const left = Math.ceil((until.current - Date.now()) / 1000)
            if (left <= 0) {
                finish("expired")
                type("")
            } else tick(left)
        }, 500)
        return () => window.clearInterval(timer)
    }, [preview, busy])

    async function send(next: string, file?: number) {
        const yaml = next === "compose"
        const draft = file === undefined ? source : undefined
        const loading = yaml && !draft
        if (busy || reason || (!loading && !valid) || document.hidden || !profile?.id || (yaml && !secureOrigin())) return
        if (loading && source && source.yaml !== source.original && !window.confirm(label("discard"))) return
        if (preview && (!reply.token || until.current <= Date.now())) return finish("expired")
        const report = executing ? register?.({ host, row }, next) : undefined
        if (executing && register && !report) return finish("unavailable")
        choose(next)
        setBusy(true)
        const seq = ++request.current
        const deadline = Date.now() + 25000
        const task = new AbortController()
        pending.current = executing ? null : task
        const timeout = setTimeout(() => task.abort(), executing ? 50000 : 25000)
        try {
            const path = "/api/v1/server/" + host.id + "/containers/control"
            const target = { action: next, id: row.id, name: row.name, token: reply?.token }
            if (preview || loading) setSource(undefined)
            let payload: object
            if (direct) payload = { ...target, confirm: row.name }
            else if (!yaml) payload = { ...target, old: next === "port" ? binding?.port : 0, value, confirm }
            else if (draft) payload = { ...target, file: draft.file, revision: draft.revision, yaml: draft.yaml }
            else payload = { ...target, file: file ?? 0 }
            const data = await dockerRequest<Reply & Partial<Source> & { compose?: boolean }>(
                path, task.signal, yaml ? { "X-Nezha-User": String(profile.id) } : {}, payload,
            )
            let result: Reply = data
            if (yaml) {
                if (!preview && deadline <= Date.now()) throw new Error()
                if (loading && data.code === "source") {
                    const index = file ?? 0
                    const { files, revision, yaml } = data
                    if (!data.compose || !Array.isArray(files) || !files[index] || typeof yaml !== "string" ||
                        bytes(yaml) > 65536 || !revision || !/^[0-9a-f]{64}$/.test(revision)) throw new Error()
                    if (seq === request.current && !document.hidden)
                        setSource({ file: index, files, yaml, original: yaml, revision })
                    return
                }
                if (data.code === "preview" && (!data.compose || loading || preview || !data.replicas)) throw new Error()
                result = { code: data.code, reason: data.reason, token: data.token, replicas: data.replicas }
            }
            const code = outcome(result.code)
            report?.(code)
            if (seq !== request.current || document.hidden) return
            if (executing || result.code !== "preview") {
                if (!preview && code === "refused" && composeReasons.has(result.reason ?? "")) {
                    if (result.reason !== "compose_yaml" && result.reason !== "compose_cli") setSource(undefined)
                    return show({ code, reason: result.reason })
                }
                return finish(code)
            }
            if (!result.token || deadline <= Date.now()) return finish("expired")
            until.current = deadline
            tick(Math.ceil((deadline - Date.now()) / 1000))
            show(result)
        } catch {
            report?.("uncertain")
            if (seq === request.current) finish(executing ? "uncertain" : "unavailable")
        } finally {
            clearTimeout(timeout)
            if (seq === request.current) { setBusy(false); type("") }
        }
    }
    if (reason) return <>{children}<p className="border-t pt-3 text-xs text-muted-foreground">
        {t("Docker.read")} · {label(reason)}
    </p></>
    if (!action) return <>{children}
        {lifecycle && <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
            <strong>{label("actions")}</strong>
            <div className="flex gap-2">
                {running && <Button variant="outline" size="sm" onClick={() => choose("restart")}><RotateCcw />{label("restart")}</Button>}
                <Button variant="outline" size="sm" onClick={() => choose(running ? "stop" : "start")}>
                    {running ? <Square /> : <Play />}{label(running ? "stop" : "start")}
                </Button>
            </div>
        </div>}
        {typeof row.compose === "boolean" && <section className="min-w-0 text-sm">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
                <strong>{label("edit")}</strong>
                {editBlocked && <small className="text-muted-foreground">{label("health")}</small>}
            </div>
            {row.compose ? <>
                <Button variant="outline" disabled={!secureOrigin()} onClick={() => send("compose")}>{label("compose")}</Button>
                <p className="mt-2 text-xs text-muted-foreground">{label(secureOrigin() ? "secrets" : "secure")}</p>
            </> : <div className="divide-y rounded-lg border">
                {Object.entries(edits).map(([key, Icon]) => <button key={key}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-muted disabled:cursor-not-allowed disabled:text-muted-foreground"
                    disabled={editBlocked || (key === "port" && !ports.length)} onClick={() => choose(key)}>
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    {key === "port" ? t("Docker.bindings") : label(key)}
                    <span className="ml-auto text-right text-xs text-muted-foreground">
                        {key === "policy" ? label("inPlace") : binding
                            ? <span className="rounded bg-amber-100 px-1.5 py-1 text-amber-900">{label("rebuild")}</span> : label("noPort")}
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </button>)}
            </div>}
        </section>}
        {lifecycle && <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            {label("stoppedOnly")}
            <Button variant="outline" size="sm" disabled={running} onClick={() => send("delete")}><Trash2 />{label("delete")}</Button>
        </div>}
    </>
    const format = (v?: string, item = binding) => port && item
        ? item.addresses.map(address => address + ":" + v).join(", ") + " → " + item.target : v || "—"
    const submit = compose ? (preview ? "applyYaml" : "checkYaml")
        : executing ? (port ? "applyPort" : "apply") : "plan"
    const warning = deleting ? "loss" : port ? "interrupt" : "warn"
    return <section className="grid min-w-0 gap-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{label(action)}</h3>
            {preview && !busy && <span className="rounded bg-amber-100 px-2 py-1 text-xs tabular-nums text-amber-900">
                {t("Docker.op.expires", { seconds })}
            </span>}
        </div>
        {reply && !preview ? <p role="status">{label(reply.reason || reply.code)}</p> : <>
            {compose ? source && <>
                {preview || source.files.length === 1 ? <code className="break-all">{source.file + 1} · {source.files[source.file]}</code> :
                    <select aria-label={label("file")} className="w-full min-w-0 rounded-md border bg-background p-2" value={source.file}
                        disabled={busy} onChange={e => send(action, Number(e.target.value))}>
                        {source.files.map((file, i) => <option key={i} value={i}>{i + 1} · {file}</option>)}
                    </select>}
                {!preview && <Textarea aria-label="Compose YAML" wrap="off" autoComplete="off" autoCorrect="off"
                    spellCheck={false} autoCapitalize="off" translate="no" className="h-[36dvh] min-w-0 font-mono text-sm"
                    disabled={busy} value={source.yaml} onChange={e => {
                        const text = e.target.value
                        setSource({ ...source, yaml: source.original.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text })
                    }} />}
            </> : preview ? <dl className="divide-y rounded-lg border">
                {[["before",reply.before],["after",reply.after]].map(([key, val], i) =>
                    <div key={key} className={"grid grid-cols-[28%_1fr] gap-2 p-3 " + (i ? "bg-emerald-500/10" : "")}>
                        <dt>{label(key!)}</dt><dd className="break-all font-mono text-xs">{format(val)}</dd>
                    </div>)}
            </dl> : edit && <>
                {port && <select aria-label={label("before")} disabled={busy} className="min-w-0 rounded-md border bg-background p-2"
                    value={binding?.port} onChange={e => { select(Number(e.target.value)); change("") }}>
                    {ports.map(p => <option key={p.port} value={p.port}>{format(String(p.port), p)}</option>)}
                </select>}
                {action === "policy" ? <select aria-label={label(action)} disabled={busy} className="rounded-md border bg-background p-2"
                    value={value} onChange={e => change(e.target.value)}>
                    {["","no","always","unless-stopped","on-failure"].map(k => <option key={k} value={k}>{k || "—"}</option>)}
                </select> : <Input autoFocus type="number" aria-label={label(action)} min={minPort} max={maxPort}
                    placeholder={minPort + "–" + maxPort} disabled={busy} value={value} onChange={e => change(e.target.value)} />}
            </>}
            <div className="space-y-1 rounded-lg bg-amber-500/10 p-3 text-xs leading-5 text-amber-900 dark:text-amber-200">
                {port && <strong className="block">{label("rebuild")}</strong>}
                {compose && preview ? t("Docker.op.impact", { replicas: reply.replicas }) : label(compose ? "editYaml" : warning)}
            </div>
            {preview && deleting && <Input aria-label={label("loss")} placeholder={row.name} value={confirm} disabled={busy}
                onChange={e => type(e.target.value)} autoComplete="off" />}
            {preview && <p className="text-xs text-muted-foreground">{label("recheck")}</p>}
        </>}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            {busy && <span role="status" className="mr-auto">{t("Loading")}</span>}
            <Button variant="outline" disabled={busy} onClick={() => (preview && edit) || (source && reply) ? show(undefined) : reset()}>{label("back")}</Button>
            {(!reply || preview) && (!compose || source) && <Button variant={deleting ? "destructive" : "default"}
                disabled={busy || !valid || (preview && deleting && confirm !== row.name)} onClick={() => send(action)}>
                {label(submit)}
            </Button>}
        </div>
    </section>
}
