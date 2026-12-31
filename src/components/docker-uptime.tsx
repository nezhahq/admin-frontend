import { useTranslation } from "react-i18next"
import type { Inventory } from "@/lib/docker-inventory"

type Row = NonNullable<Inventory["containers"]>[number]

export function DockerUptime({ row, now, compact }: { row: Row; now?: number; compact?: boolean }) {
    const { t } = useTranslation()
    const { started, created = 0 } = row
    if (row.state !== "running") return null
    if (!now || !Number.isSafeInteger(now) || !started || !Number.isSafeInteger(started) ||
        started < Math.max(1, created) || started > now || now > 253402300799) {
        return compact ? null : <span className="block text-xs text-muted-foreground">{t("Docker.uptime")} · —</span>
    }
    const seconds = now - started
    const days = Math.floor(seconds / 86400)
    const clock = new Date((seconds % 86400) * 1000).toISOString().slice(11, 19)
    const duration = (days ? days + t("Docker.dayUnit") + " " : "") + clock
    const date = new Date(started * 1000)
    return <span className="block text-xs tabular-nums text-muted-foreground">
        {compact ? duration : <>
            <span className="block">{t("Docker.uptime")} · {duration}</span>
            <span className="block">{t("Docker.startedAt")} · <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></span>
        </>}
    </span>
}
