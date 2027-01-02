import type { Container } from "@/hooks/useDockerFleet"
import { useTranslation } from "react-i18next"

export function DockerNetwork({ row }: { row: Container }) {
    const { t } = useTranslation()
    const missing = t("Docker.unreported")
    const ports = row.ports
    return <>
        <div className="min-w-0 space-y-1">
            <dt className="text-muted-foreground">{t("Docker.network")}</dt>
            <dd className="break-all font-mono text-xs leading-5">{row.network_mode || missing}</dd>
        </div>
        <div className="min-w-0 space-y-1">
            <dt className="text-muted-foreground">{t("Docker.bindings")}</dt>
            <dd className="min-w-0 space-y-1">
                {ports === "limit" ? t("Docker.limit") : !ports ? missing :
                    !ports.length ? t("Docker.noBindings") : ports.map((b, i) => {
                        const ip = b.IP?.includes(":") ? "[" + b.IP + "]" : b.IP || missing
                        return <div className="flex flex-wrap gap-x-1.5 font-mono text-xs leading-5" key={i}>
                            {b.PublicPort ? <span className="break-all">{ip}:{b.PublicPort} →</span>
                                : <span className="text-muted-foreground">{t("Docker.exposed")}</span>}
                            <span>{b.PrivatePort}/{b.Type}</span>
                        </div>
                    })}
            </dd>
        </div>
    </>
}
