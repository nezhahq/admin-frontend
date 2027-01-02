import { observeInventory } from "@/lib/docker-inventory"
import { updateContainerRule } from "@/lib/docker-rules"
import { createAlertRule } from "@/api/alert-rule"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { IconButton } from "@/components/xui/icon-button"
import { MultiSelect } from "@/components/xui/multi-select"
import { conv } from "@/lib/utils"
import { useAuth } from "@/hooks/useAuth"
import { useNotification } from "@/hooks/useNotfication"
import { useServer } from "@/hooks/useServer"
import { ModelAlertRule, ModelRule } from "@/types"
import { Bell } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { KeyedMutator } from "swr"

const defaults = { stopped: 60, unhealthy: 180, restart: 300, missing: 120, engine: 120 }
type Kind = keyof typeof defaults
interface Props {
    data?: ModelAlertRule
    mutate: KeyedMutator<ModelAlertRule[]>
}
type Condition = { kind: Kind; name?: string; image?: string; count?: number }

export function DockerAlert(props: Props) {
    const { t } = useTranslation()
    const { profile } = useAuth()
    const [open, setOpen] = useState(false)
    if (profile?.role !== 0) return null
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                {props.data ? <IconButton variant="outline" icon="edit" /> :
                    <Button variant="outline" size="sm"><Bell className="size-4" />{t("Docker.alert")}</Button>}
            </DialogTrigger>
            {open && <Editor {...props} close={() => setOpen(false)} />}
        </Dialog>
    )
}

function Editor({ data, mutate, close }: Props & { close: () => void }) {
    const { t } = useTranslation()
    const { servers = [] } = useServer()
    const { notifierGroup } = useNotification()
    const rule = data?.rules[0] as (ModelRule & { docker: Condition }) | undefined
    const initial = rule?.docker.kind ?? "stopped"
    const [kind, setKind] = useState<Kind>(initial)
    const [cover, setCover] = useState(rule?.cover ?? 1)
    const [selection, setSelection] = useState(() => Object.keys(rule?.ignore ?? {}).filter(id => rule?.ignore?.[id]))
    const needsServer = cover === 1 && selection.length === 0
    const sid = cover === 1 && selection.length === 1 ? selection[0] : ""
    const [target, pick] = useState(rule?.docker.name ?? "")
    const [image, filter] = useState(rule?.docker.image ?? "")
    const [specific, scope] = useState(!!(target || image))
    const [gid, group] = useState(data ? String(data.notification_group_id) : "")
    const [busy, setBusy] = useState(false)
    const choices = (label: string, value: string, change: (v: string) => void, items: [string, string][]) => (
        <div className="grid gap-2">
            <Label>{label}</Label>
            <Select value={value} onValueChange={change}>
                <SelectTrigger aria-label={label} className="w-full"><SelectValue placeholder={label} /></SelectTrigger>
                <SelectContent>{items.map(([id, text]) => <SelectItem key={id} value={id}>{text}</SelectItem>)}</SelectContent>
            </Select>
        </div>
    )
    return (
        <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-xl">
            <DialogHeader>
                <DialogTitle>{t("Docker.alert")}</DialogTitle>
                <DialogDescription>{t("Docker.notice")}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-4" onSubmit={async e => {
                e.preventDefault()
                if (needsServer || !gid || busy) return
                const form = new FormData(e.currentTarget)
                const docker: Condition = { kind }
                if (kind !== "engine" && specific) {
                    docker.name = target.trim()
                    docker.image = image.trim()
                    if (!docker.name && !docker.image) return
                }
                if (kind === "restart") docker.count = Number(form.get("count"))
                const payload = {
                    name: String(form.get("name")).trim(),
                    enable: form.has("enabled"),
                    trigger_mode: 1, notification_group_id: Number(gid),
                    fail_trigger_tasks: [], recover_trigger_tasks: [],
                    rules: [{ type: "docker", cover, ignore: conv.arrToRecord(selection), duration: Number(form.get("duration")), docker }],
                }
                setBusy(true)
                try {
                    if (data) await updateContainerRule(data, payload)
                    else await createAlertRule(payload)
                    close()
                    void mutate()
                } catch {
                    toast.error(t("Docker.conflict"))
                    void mutate()
                } finally {
                    setBusy(false)
                }
            }}>
                <Label className="grid gap-2">{t("Name")}<Input name="name" required maxLength={100} defaultValue={data?.name} /></Label>
                <div className="grid gap-4 sm:grid-cols-2">
                    {choices(t("Coverage"), String(cover), v => setCover(Number(v)), [
                        ["1", t("AlertRules.IgnoreAllSelectSpecific")], ["0", t("AlertRules.CoverAllServers")],
                    ])}
                    <div className="grid min-w-0 gap-2">
                        <Label>{t(cover === 1 ? "SpecificServers" : "Docker.exclude")}</Label>
                        <MultiSelect type="button" options={servers.map(s => ({value:String(s.id), label:s.name + " #" + s.id}))}
                            defaultValue={selection} onValueChange={setSelection}
                            placeholder={t("Docker.node")} />
                    </div>
                    {choices(t("NotifierGroup"), gid, group, (notifierGroup ?? []).map(n => [String(n.group.id), n.group.name]))}
                    {choices(t("Docker.condition"), kind, v => setKind(v as Kind), Object.keys(defaults).map(k => [k, t("Docker.event." + k)]))}
                    <Label className="grid gap-2">{t(kind === "restart" ? "Docker.window" : "Docker.seconds")}
                        <Input key={kind} name="duration" type="number" min={3} max={kind === "restart" ? 3600 : 86400} required defaultValue={initial === kind ? rule?.duration ?? defaults[kind] : defaults[kind]} />
                    </Label>
                    {kind === "restart" && <Label className="grid gap-2">{t("Docker.times")}<Input name="count" type="number" required min={1} max={16} defaultValue={rule?.docker.count ?? 3} /></Label>}
                    {kind !== "engine" && <div className="grid gap-3 sm:col-span-2">
                        {choices(t("Docker.scope"), specific ? "one" : "all", v => scope(v === "one"), [
                            ["all", t("Docker.allTargets")], ["one", t("Docker.specific")],
                        ])}
                        {specific && <>
                            <Target key={sid} sid={sid} name={target} pick={pick} />
                            <Label className="grid gap-2">{t("Docker.imageFilter")}
                                <Input name="image" maxLength={512} value={image} onChange={e => filter(e.target.value)} placeholder={t("Docker.exact")} />
                            </Label>
                        </>}
                    </div>}
                </div>
                <p className="text-sm text-muted-foreground">{t("Docker.help." + kind)}</p>
                <DialogFooter className="items-center gap-4">
                    <Label className="mr-auto flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={data?.enable ?? false} />{t("Enable")}</Label>
                    <Button type="submit" disabled={needsServer || !gid || busy || (kind !== "engine" && specific && !target.trim() && !image.trim())}>{t("Docker.save")}</Button>
                </DialogFooter>
            </form>
        </DialogContent>
    )
}

function Target({ sid, name, pick }: { sid: string; name: string; pick: (v: string) => void }) {
    const { t } = useTranslation()
    const [rows, set] = useState<{ name: string; image: string }[]>([])
    const [limit, setLimit] = useState(false)
    useEffect(() => {
        if (!sid) return
        return observeInventory(Number(sid), page => {
            setLimit(page?.status === "limit")
            set((page?.containers ?? []).map(({ name, image }) => ({ name, image })))
        })
    }, [sid])
    return <div className="grid gap-2">
        <Label htmlFor="docker-target">{t("Docker.containerFilter")}</Label>
        <Input id="docker-target" name="container" maxLength={255} value={name} onChange={e => pick(e.target.value)} placeholder={t("Docker.choose")} />
        {limit && <p role="alert" className="text-sm text-amber-700">{t("Docker.partial")}</p>}
        <div className="max-h-32 overflow-y-auto">
            {rows.filter(r => r.name.toLowerCase().includes(name.toLowerCase())).map(r =>
                <button type="button" key={r.name} className="block w-full truncate rounded p-2 text-left text-sm hover:bg-muted" onClick={() => pick(r.name)}>
                    {r.name} · {r.image}
                </button>)}
        </div>
    </div>
}
