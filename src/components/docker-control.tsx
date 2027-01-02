import { Pencil, Play, RotateCcw, Square, Trash2 } from "lucide-react"
import { invalidateDockerViews, watchDockerViews } from "@/lib/docker-keys"
import { FetcherMethod, fetcher } from "@/api/api"
import { DockerRequestRejected, dockerRequest } from "@/lib/docker-inventory"
import { DockerEditor } from "./docker-editor"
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

type Reply = {
    code: string; reason?: string; token?: string; before?: string; after?: string
    project?: string; service?: string; affected?: string[]; replicas?: number
}
type Source = { work_dir?: string; service?: string; valid?: boolean; file: number; files: string[]; revision: string; yaml: string; original: string }
const encoder = new TextEncoder()
const withinLimit = (text: string) => encoder.encode(text).length <= 64 * 1024
function secureOrigin() {
    return location.protocol === "https:" || location.protocol === "http:" &&
        (location.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(location.hostname))
}

const composeReasons = new Set([
    "compose_labels", "compose_path", "compose_mismatch",
    "compose_yaml", "compose_cli", "compose_unsafe",
])

type Target = { host: NodeView; row: Container }
type Receipt = { seq: number; user: number; node: number; target: string; action: string; code: string }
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
        nodes?.some(n => n.id === node && n.manage === true && n.status === "ready"),
        [nodes])
    const user = profile?.role === 0 ? profile.id : undefined
    useEffect(() => {
        setItems(old => {
            const next = old.filter(r => r.user === user && (document.hidden || !nodes || nodes.some(n =>
                n.id === r.node && n.status !== "disabled" && (n.status !== "ready" || n.manage))))
            return next.length === old.length ? old : next
        })
    }, [nodes, user])
    const register: RegisterConfirmation = ({ host, row }, action) => {
        if (!user || !allowed(host.id) || document.hidden || items.some(r => !r.code && r.node === host.id) ||
            items.filter(r => !r.code).length >= 8) return
        const receipt = { seq: ++seq.current, user, node: host.id, target: row.id.slice(0, 12), action, code: "" }
        setItems(old => {
            let completed = 0
            return [receipt, ...old.filter(r => !r.code || ++completed <= 8)]
        })
        return code => setItems(old => old.map(r => r === receipt ? { ...r, code } : r))
    }
    const notices = !document.hidden && items.filter(r => r.user === user && allowed(r.node)).map(r =>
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
    if (host.manage !== true || host.status !== "ready") return host.disabled_reason ?? "disabled"
    if (!row.compose) return lifecycleReason(row)
}

function lifecycleReason(row: Container) {
    if (!["running", "exited", "created"].includes(row.state)) return "wrongState"
}

export function canManage(target: Target, role?: number) {
    return !readOnlyReason(target, role)
}

export function Controls({ host, row, children, register, paused }: Target & { children: ReactNode; register?: RegisterConfirmation; paused?: boolean }) {
    const { t } = useTranslation()
    const { profile } = useAuth()
    const label = (k: string) => t("Docker.op." + k)
    const reason = readOnlyReason({ host, row }, profile?.role)
    const health = currentHealth(row)
    const editBlocked = !row.compose && (!!health && health !== "healthy" || row.state === "created")
    const editReason = !secureOrigin() ? "secure"
        : host.can_edit !== true ? host.disabled_reason ?? "disabled" : undefined
    const running = row.state === "running"
    const lifecycle = !lifecycleReason(row)
    const [action, choose] = useState("")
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
    const edit = compose || action === "run"
    const deleting = action === "delete"
    const direct = ["start", "stop", "restart"].includes(action)
    const executing = preview || direct
    const valid = !edit || source?.yaml && source.valid !== false && source.yaml !== source.original && withinLimit(source.yaml)

    function finish(code: string, preserveDraft = code === "expired") {
        if (preserveDraft && source) {
            show(undefined)
            toast.error(label(code))
            return
        }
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
        choose("")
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
    }, [reason, profile?.id, host.id, row.id, row.name, editReason, editBlocked, row.state, row.compose])
    useEffect(() => {
        if (!paused) return
        cancel()
        setBusy(false)
        show(undefined)
        type("")
        if (!source) choose("")
    }, [paused, source])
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
        const yaml = next === "compose" || next === "run"
        const draft = file === undefined ? source : undefined
        const loading = yaml && !draft
        if (busy || reason || (!loading && !valid) || document.hidden || !profile?.id || (yaml && (editBlocked || editReason))) return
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
            else if (!yaml) payload = { ...target, confirm }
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
                    const { files = [], revision, yaml, service, work_dir } = data
                    if (next==="compose" && (!data.compose || !Array.isArray(files) || !files[index]) || typeof yaml !== "string" ||
                        !withinLimit(yaml) || !revision || !/^[0-9a-f]{64}$/.test(revision)) throw new Error()
                    if (seq === request.current && !document.hidden) {
                        const text = next === "run" ? JSON.stringify(JSON.parse(yaml), null, 2) : yaml
                        setSource({ service, work_dir, file: index, files, yaml: text, original: text, revision })
                    }
                    return
                }
                const { code, reason, token, after, project, service, affected, replicas } = data
                if (code === "preview" && (loading || preview || next === "compose" &&
                    (!data.compose || !project || !service || !replicas || !Array.isArray(affected) || !affected.length))) throw new Error()
                result = { code, reason, token, after, project, service, affected, replicas }
            }
            const code = outcome(result.code)
            report?.(code)
            if (seq !== request.current || document.hidden) return
            if (executing || result.code !== "preview") {
                if (!executing && draft && code === "uncertain") return finish("unavailable", true)
                if (!preview && next==="run" && code==="refused" && draft) return show({code})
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
        } catch (error) {
            report?.("uncertain")
            if (seq !== request.current) return
            if (executing) finish("uncertain")
            else finish("unavailable", !!draft && !(error instanceof DockerRequestRejected))
        } finally {
            clearTimeout(timeout)
            if (seq === request.current) { setBusy(false); type("") }
        }
    }
    if (paused) return null
    if (reason) return <>{children}<p className="border-t pt-3 text-xs text-muted-foreground">
        {t("Docker.read")} · {label(reason)}
    </p></>
    if (!action || (edit && editReason)) return <>{children}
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
            <Button variant="outline" disabled={!!editReason || editBlocked} onClick={() => send(row.compose?"compose":"run")}><Pencil/>{label(row.compose?"compose":"run")}</Button>
            <p className="mt-2 text-xs text-muted-foreground">{label(editReason ?? "secrets")}</p>
        </section>}
        {lifecycle && <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            {label("stoppedOnly")}
            <Button variant="outline" size="sm" disabled={row.state !== "exited"} onClick={() => send("delete")}><Trash2 />{label("delete")}</Button>
        </div>}
    </>
    const submit = edit ? (preview ? "applyYaml" : "checkYaml") : executing ? "apply" : "plan"
    let warning = label(deleting ? "loss" : "warn")
    if (compose) warning = label(preview ? "impact" : "editYaml")
    if (action === "run") {
        warning = label("runHelp")
        if (preview) warning = label(reply.after === "rebuild" ? "interrupt" : "inPlace")
    }
    return <section className="grid min-w-0 gap-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{label(action)}</h3>
            {preview && !busy && <span className="rounded bg-amber-100 px-2 py-1 text-xs tabular-nums text-amber-900">
                {t("Docker.op.expires", { seconds })}
            </span>}
        </div>
        {reply && !preview ? <p role="status">{label(reply.reason || reply.code)}</p> : <>
            {edit ? source && <>
                {compose && (preview || source.files.length === 1 ? <code className="break-all">{source.file + 1} · {source.files[source.file]}</code> :
                    <select aria-label={label("file")} className="w-full min-w-0 rounded-md border bg-background p-2" value={source.file}
                        disabled={busy} onChange={e => send(action, Number(e.target.value))}>
                        {source.files.map((file, i) => <option key={i} value={i}>{i + 1} · {file}</option>)}
                    </select>)}
                {compose && preview && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                    <dt className="text-muted-foreground">{label("projectService")}</dt>
                    <dd className="break-all">{reply.project} / {reply.service}</dd>
                    <dt className="text-muted-foreground">{label("replicas")}</dt>
                    <dd>{reply.affected?.length} → {reply.replicas}</dd>
                    <dt className="text-muted-foreground">{label("affected")}</dt>
                    <dd className="max-h-32 overflow-auto break-all">{reply.affected?.join(", ")}</dd>
                </dl>}
                {!preview && <fieldset disabled={busy} className="min-w-0">
                    <DockerEditor host={host.id} compose={compose} service={source.service} workDir={source.work_dir} text={source.yaml}
                        change={(yaml,valid)=>setSource({...source,yaml,valid})}/>
                    {source.valid===false && <p className="pt-2 text-xs text-destructive">{label("incomplete")}</p>}
                </fieldset>}
            </> : preview && <p>{label("before")} · {reply.before} → {reply.after}</p>}
            <div className="space-y-1 rounded-lg bg-amber-500/10 p-3 text-xs leading-5 text-amber-900 dark:text-amber-200">
                {warning}
            </div>
            {preview && deleting && <Input aria-label={label("loss")} placeholder={row.name} value={confirm} disabled={busy}
                onChange={e => type(e.target.value)} autoComplete="off" />}
            {preview && <p className="text-xs text-muted-foreground">{label("recheck")}</p>}
        </>}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            {busy && <span role="status" className="mr-auto">{t("Loading")}</span>}
            <Button variant="outline" disabled={busy} onClick={() => (preview && edit) || (source && reply) ? show(undefined) : reset()}>{label("back")}</Button>
            {(!reply || preview) && (!edit || source) && <Button variant={deleting ? "destructive" : "default"}
                disabled={busy || !valid || (preview && deleting && confirm !== row.name)} onClick={() => send(action)}>
                {label(submit)}
            </Button>}
        </div>
    </section>
}
