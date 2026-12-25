import { AgentUpdateMode, forceUpdateServer } from "@/api/server"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { IconButton } from "@/components/xui/icon-button"
import { ModelForceUpdateResponse } from "@/types"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

export function ForceUpdateMenu({ serverIds }: { serverIds: number[] }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [updating, setUpdating] = useState(false)

    const handleOpenChange = (next: boolean) => {
        if (next && serverIds.length < 1) {
            toast(t("Error"), {
                description: t("Results.SelectAtLeastOneServer"),
            })
            return
        }
        setOpen(next)
    }

    const update = async (mode: AgentUpdateMode) => {
        setUpdating(true)
        // The dashboard answers once the agents have installed the update, or
        // after most of a minute, so the click needs an immediate reaction.
        const progress =
            mode === "dashboard" ? toast.loading(t("AgentUpdate.Delivering")) : undefined
        let resp: ModelForceUpdateResponse
        try {
            resp = await forceUpdateServer(serverIds, mode)
        } catch (e) {
            console.error(e)
            toast(t("Error"), {
                description: t("Results.UnExpectedError"),
            })
            return
        } finally {
            if (progress !== undefined) toast.dismiss(progress)
            setUpdating(false)
        }

        const summary = [
            { label: t("Success"), ids: resp.success },
            { label: t("AgentUpdate.Pending"), ids: resp.pending },
            { label: t("Failure"), ids: resp.failure },
            { label: t("Offline"), ids: resp.offline },
        ]
            .filter(({ ids }) => ids?.length)
            .map(({ label, ids }) => `${label} [${ids!.join(",")}]`)
            .join(" ")
        const reasons = Object.entries(resp.errors ?? {}).map(([id, reason]) => `#${id}: ${reason}`)
        toast(t("Done"), {
            description: [`${t("Results.ForceUpdate")} ${summary}`, ...reasons].join("\n"),
            descriptionClassName: "whitespace-pre-line break-words",
            duration: reasons.length ? 15_000 : undefined,
        })
    }

    const options: { mode: AgentUpdateMode; label: string; hint: string }[] = [
        { mode: "agent", label: t("AgentUpdate.ByAgent"), hint: t("AgentUpdate.ByAgentHint") },
        {
            mode: "dashboard",
            label: t("AgentUpdate.ByDashboard"),
            hint: t("AgentUpdate.ByDashboardHint"),
        },
    ]

    return (
        <DropdownMenu open={open} onOpenChange={handleOpenChange}>
            <DropdownMenuTrigger asChild>
                <IconButton
                    icon="update"
                    title={t("AgentUpdate.Title")}
                    aria-label={t("AgentUpdate.Title")}
                    disabled={updating}
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-xs">
                {options.map(({ mode, label, hint }) => (
                    <DropdownMenuItem
                        key={mode}
                        className="flex-col items-start gap-0.5"
                        onSelect={() => update(mode)}
                    >
                        <span>{label}</span>
                        <span className="text-xs text-muted-foreground">{hint}</span>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
