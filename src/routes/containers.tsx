import { useAuth } from "@/hooks/useAuth"
import { canManage, Controls, Visibility, useControlReceipts, type RegisterConfirmation } from "@/components/docker-control"
import { DockerUptime } from "@/components/docker-uptime"
import { DockerNetwork } from "@/components/docker-network"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { attention, currentHealth, useDockerFleet, type Container, type NodeView } from "@/hooks/useDockerFleet"
import { cn } from "@/lib/utils"
import { Box, Boxes, ChevronLeft, ChevronRight, CircleAlert, CirclePlay, Eye, RefreshCw, Search, Server, X } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

type Entry = { host: NodeView; row: Container }
const keyOf = ({ host, row }: Entry) => host.id + "/" + row.id
const timestamp = (value: number) => value ? new Date(value * 1000).toLocaleString() : "—"
const nodeLabel = { ready: "ready", offline: "offNode", error: "errNode", stale: "staleNode", pending: "pendingNode", unavailable: "noNode", disabled: "noNode", limit: "limit" }
const states = ["running", "exited", "restarting", "paused", "created", "dead", "removing"]

function Pick({ label, value, options, change }: {
    label: string; value: string; options: string[][]; change: (v: string) => void
}) {
    return <Select value={value} onValueChange={change}>
        <SelectTrigger aria-label={label} className="h-9 min-w-0 gap-2 [&>span]:truncate">
            <SelectValue />
        </SelectTrigger>
        <SelectContent>{options.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
    </Select>
}

function Status({ value }: { value: string }) {
    const { t } = useTranslation()
    const color = ["unhealthy", "dead", "errNode"].includes(value)
        ? "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300"
        : ["healthy", "running", "ready"].includes(value)
        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
        : ["starting", "restarting", "paused", "staleNode", "limit"].includes(value)
        ? "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
        : "bg-muted text-muted-foreground"
    return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium", color)}>
        <span className="size-1.5 rounded-full bg-current" />{t("Docker." + value)}
    </span>
}

function origin(row: Container) {
    return row.compose ? "Compose" : row.compose === false ? "Docker Run" : null
}

function Details({ entry, close, register, paused }: { entry: Entry; close: () => void; register: RegisterConfirmation; paused: boolean }) {
    const { t } = useTranslation()
    const { row, host } = entry
    const health = currentHealth(row)
    return <Dialog open onOpenChange={open => { if (!open) close() }}>
        <DialogContent className="max-h-[94dvh] max-w-[650px] grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-t-2xl px-4 py-5 max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 sm:px-6">
            {paused ? <DialogHeader>
                <DialogTitle>{t("Docker.failed")}</DialogTitle>
                <DialogDescription>{t("Docker.refreshNote")}</DialogDescription>
            </DialogHeader> : <DialogHeader className="min-w-0 border-b pb-4 text-left">
                <DialogTitle className="flex flex-wrap items-center gap-2 break-all pr-6">
                    <Box className="size-5 shrink-0" />{row.name}<Status value={row.state} />
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-2 break-all text-xs">
                    <Server className="size-4" />{host.name} #{host.id}
                    <span className="rounded border px-1.5 py-0.5">{origin(row) ?? t("Docker.op.unknown")}</span>
                    <code>{row.id.slice(0,12)}</code>
                </DialogDescription>
            </DialogHeader>}
            <Controls key={keyOf(entry)} host={host} row={row} register={register} paused={paused}>
                <dl className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3 text-xs">
                    <div className="space-y-1">
                        <dt className="text-muted-foreground">{t("Docker.image")}</dt>
                        <dd className="break-all font-mono leading-5">{row.image}</dd>
                    </div>
                    <DockerNetwork row={row} />
                    <div className="space-y-1">
                        <dt className="text-muted-foreground">{t("Docker.healthTitle")}</dt>
                        <dd>{health ? <Status value={health} /> : t("Docker.unreported")}</dd>
                    </div>
                </dl>
                <DockerUptime row={row} now={host.server_time} />
                <details className="space-y-2 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">{t("Docker.op.more")}</summary>
                    <p className="break-all font-mono">{t("Docker.cid")} · {row.id}</p>
                    <p>{t("Docker.ago")} · {timestamp(host.updated_at)}</p>
                </details>
            </Controls>
        </DialogContent>
    </Dialog>
}

function InventoryRow({ entry, open }: { entry: Entry; open: () => void }) {
    const { t } = useTranslation()
    const { row, host } = entry
    const health = currentHealth(row)
    const { profile } = useAuth()
    return <TableRow onClick={open} className="cursor-pointer">
        <TableCell className="min-w-0 px-3 py-3">
            <button onClick={e => { e.stopPropagation(); open() }} className="flex w-full min-w-0 items-center gap-2 text-left font-medium hover:underline">
                <Box className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate" title={row.name}>{row.name}</span>
            </button>
            {origin(row) && <span className="ml-6 text-xs text-muted-foreground">{origin(row)}</span>}
            <div className="mt-1 truncate text-xs text-muted-foreground md:hidden">{host.name} · #{host.id}</div>
            <div className="mt-1 truncate text-xs text-muted-foreground md:hidden">{row.image}</div>
        </TableCell>
        <TableCell className="hidden truncate px-3 py-3 md:table-cell" title={host.name}>
            {host.name} <span className="text-xs text-muted-foreground">#{host.id}</span>
        </TableCell>
        <TableCell className="hidden truncate px-3 py-3 font-mono text-xs md:table-cell" title={row.image}>{row.image}</TableCell>
        <TableCell className="px-2 py-3">
            <div className="flex flex-col items-start gap-1">
                <Status value={row.state} />
                <DockerUptime row={row} now={host.server_time} compact />
                {health && <span className="md:hidden"><Status value={health} /></span>}
            </div>
        </TableCell>
        <TableCell className="hidden px-2 py-3 md:table-cell">
            {health ? <Status value={health} /> : <span className="text-xs text-muted-foreground">{t("Docker.unreported")}</span>}
        </TableCell>
        <TableCell className="hidden text-xs lg:table-cell">{canManage(entry, profile?.role) ? t("Docker.op.manage") : t("Docker.read")}</TableCell>
        <TableCell className="p-0 text-muted-foreground"><ChevronRight aria-hidden className="size-4" /></TableCell>
    </TableRow>
}

function HostRow({ host }: { host: NodeView }) {
    const { t } = useTranslation()
    return <div className="grid grid-cols-[1fr_auto] items-center gap-2 border-b px-4 py-3 last:border-0 sm:grid-cols-[1fr_22%_20%_25%]">
        <div className="min-w-0 truncate font-medium">{host.name} <span className="text-muted-foreground">#{host.id}</span></div>
        <div><Status value={nodeLabel[host.status]} /></div>
        <span className="text-xs text-muted-foreground">{host.status === "ready" ? t("Docker.listCount") + " · " + (host.containers?.length ?? 0) : t("Docker.unreported")}</span>
        <span className="text-right text-xs text-muted-foreground">{timestamp(host.updated_at)}</span>
    </div>
}

export default function Containers({ server = "*", paused = false }: { server?: string; paused?: boolean }) {
    const { t } = useTranslation()
    const { nodes: inventory, busy, updated, refresh } = useDockerFleet(paused)
    const nodes = paused ? null : inventory
    const { register, notices } = useControlReceipts(nodes)
    const [selected, setSelected] = useState<Entry>()
    const [page, setPage] = useState(0)
    const [tab, setTab] = useState("list")
    const [node, setNode] = useState(server)
    const [state, setState] = useState("*")
    const [search, setSearch] = useState("")
    const all = nodes ?? []
    const hosts = all.filter(h => node === "*" || String(h.id) === node)
    const incomplete = hosts.filter(h => h.status === "limit" || (h.monitoring_skipped ?? 0) > 0)
    const entries = all.flatMap(host => (host.containers ?? []).map(row => ({ host, row })))
    const selectedRow = nodes === null ? selected : selected && entries.find(e => keyOf(e) === keyOf(selected))
    const query = search.trim().toLowerCase()
    const filtered = entries.filter(({ host, row }) =>
        (node === "*" || String(host.id) === node) &&
        (state === "*" || row.state === state || (state === "issues" && attention(row)) || currentHealth(row) === state) &&
        [row.name, row.image].some(v => v.toLowerCase().includes(query)))
    const count = tab === "list" ? filtered.length : hosts.length
    const pageCount = Math.max(1, Math.ceil(count / 15))
    const index = Math.min(page, pageCount - 1)
    const offset = index * 15
    const reporting = all.filter(n => n.status === "ready").length
    const stats = [
        { key: "total", value: entries.length, icon: Boxes, color: "text-muted-foreground" },
        { key: "running", value: entries.filter(e => e.row.state === "running").length, icon: CirclePlay, color: "text-emerald-600 dark:text-emerald-400" },
        { key: "issues", value: entries.filter(e => attention(e.row)).length, icon: CircleAlert, color: "text-amber-600 dark:text-amber-400" },
        { key: "reporting", value: reporting + " / " + all.length, icon: Server, color: "text-blue-600 dark:text-blue-400" },
    ]
    useEffect(() => {
        if (selected && !selectedRow) setSelected(undefined)
    }, [selected, selectedRow])
    const changeTab = (v: string) => { setTab(v); setPage(0) }
    const clear = () => { setNode("*"); setState("*"); setSearch(""); setPage(0) }
    const label = (key: string) => t("Docker." + key)
    const message = !hosts.length ? "nodata" : hosts.some(h => h.status === "limit") ? "partial"
        : !hosts.some(h => h.status === "ready") ? "noCurrent" : !hosts.some(h => h.containers?.length) ? "empty" : "noMatch"
    return <main className="mx-auto px-3 pt-6">
        {!paused && <Visibility />}
        {notices}
        <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
                <h1 className="text-3xl font-bold tracking-tight">{label("fleet")}</h1>
                <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground">
                    <Eye className="size-3.5" />{label("hosts")} · {all.length}
                </span>
            </div>
            <div className="flex items-center gap-3">
                {updated && <span className="hidden text-xs text-muted-foreground sm:block" title={label("refreshNote")}>
                    {label("synced")} {updated.toLocaleTimeString()}
                </span>}
                <Button size="sm" variant="outline" disabled={paused || busy} onClick={refresh}><RefreshCw className={busy ? "animate-spin" : ""} />{label("sync")}</Button>
            </div>
        </div>
        {!nodes ? <div role="status" className="my-6 rounded-lg border p-8 text-center text-muted-foreground">
            {nodes === null ? label("failed") : t("Loading")}
        </div> : <>
            <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
                {stats.map(({ key, value, icon: Icon, color }) =>
                    <button key={key} className="flex items-center justify-between rounded-lg border bg-card px-3 py-3 text-left hover:bg-muted/50 sm:px-4"
                        onClick={() => { clear(); changeTab(key === "reporting" ? "hosts" : "list"); if (key === "issues" || key === "running") setState(key) }}>
                        <div><div className="text-xs text-muted-foreground sm:text-sm">{label(key)}</div>
                            <div className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{value}</div></div>
                        <Icon className={cn("size-5 shrink-0",color)} />
                    </button>)}
            </div>
            {incomplete.length > 0 && <div role="alert" className="mt-4 space-y-1 rounded-md bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
                {incomplete.map(h => <p key={h.id}>
                    {h.name} #{h.id} · {h.status === "limit" && label("partial")}{" "}
                    {!!h.monitoring_skipped && t("Docker.skipped", { total: h.monitoring_skipped })}
                </p>)}
            </div>}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex gap-0.5 rounded-lg bg-muted p-1">
                    {["list","hosts"].map(key =>
                        <Button key={key} aria-pressed={key === tab} size="sm" variant="ghost"
                            className={cn("h-8 px-2.5 text-xs sm:text-sm",tab === key ? "bg-background shadow-sm hover:bg-background" : "text-muted-foreground")}
                            onClick={() => changeTab(key)}>{label(key)}
                            {key === "hosts" && all.length > reporting && <span className="rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{all.length-reporting}</span>}
                        </Button>)}
                </div>
                <div className={cn("grid w-full gap-2 md:w-auto",tab === "list" ? "grid-cols-2 md:grid-cols-[minmax(12rem,1fr)_10rem_9rem]" : "md:w-56")}>
                    {tab === "list" && <div className="relative col-span-2 md:col-span-1">
                        <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
                        <Input aria-label={label("search")} placeholder={label("search")} value={search} className="h-9 pl-9 pr-7 text-sm" onChange={e => { setSearch(e.target.value);setPage(0) }} />
                        {search && <button aria-label={label("reset")} className="absolute right-2 top-2.5" onClick={() => setSearch("")}><X className="size-4" /></button>}
                    </div>}
                    <Pick label={label("allHosts")} value={node} change={v => { setNode(v); setPage(0) }}
                        options={[["*",label("allHosts")], ...(!hosts.length && node !== "*" ? [[node,label("nodata")]] : []),
                            ...all.map(h => [String(h.id),h.name+" · #"+h.id])]} />
                    {tab === "list" && <Pick label={label("allStates")} value={state} change={v => { setState(v); setPage(0) }}
                        options={[["*",label("allStates")],...["issues",...states,"unhealthy","healthy","starting"].map(v => [v,label(v)])]} />}
                </div>
            </div>
            <section className="mt-3 overflow-hidden rounded-lg border">
                {tab === "list" && <Table className="table-fixed">
                    <TableHeader className="bg-muted/50"><TableRow>
                        <TableHead className="px-3 md:w-[21%]">{label("name")}</TableHead>
                        <TableHead className="hidden w-[18%] px-3 md:table-cell">{label("hosts")}</TableHead>
                        <TableHead className="hidden px-3 md:table-cell">{label("image")}</TableHead>
                        <TableHead className="w-28 px-2">{label("stateTitle")}</TableHead>
                        <TableHead className="hidden w-28 px-2 md:table-cell">{label("healthTitle")}</TableHead>
                        <TableHead className="hidden w-24 lg:table-cell">{label("op.access")}</TableHead>
                        <TableHead className="w-7 p-0"><span className="sr-only">{label("details")}</span></TableHead>
                    </TableRow></TableHeader>
                    <TableBody>{filtered.slice(offset,offset+15).map(e =>
                        <InventoryRow key={keyOf(e)} entry={e} open={() => setSelected({ row:e.row, host:{...e.host, containers:null} })} />)}</TableBody>
                </Table>}
                {tab === "hosts" && hosts.slice(offset,offset+15).map(h => <HostRow host={h} key={h.id} />)}
                {!count && <div role="status" className="flex flex-col items-center gap-2 py-10 text-muted-foreground">
                    {label(message)}
                    {(node !== "*" || search || state !== "*") && <Button variant="link" onClick={clear}>{label("reset")}</Button>}
                </div>}
            </section>
            <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                <span>{count} {label("rows")}</span>
                {pageCount > 1 ? <div className="flex items-center gap-2">
                    <Button aria-label={label("previous")} size="sm" variant="outline" disabled={!index} onClick={() => setPage(index - 1)}><ChevronLeft /></Button>
                    {index+1} / {pageCount}
                    <Button aria-label={label("next")} size="sm" variant="outline" disabled={index+1===pageCount} onClick={() => setPage(index+1)}><ChevronRight /></Button>
                </div> : <span>{label("refreshNote")}</span>}
            </div>
        </>}
        {selectedRow && <Details entry={selectedRow} register={register} paused={nodes === null} close={() => setSelected(undefined)} />}
    </main>
}
