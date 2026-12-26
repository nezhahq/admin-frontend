import { FetcherError } from "@/api/api"
import { AgentUpdateMode, forceUpdateServer, getDashboardUpdate } from "@/api/server"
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

    const refusalReasons = new Map([
        ["disable_auto_update", t("AgentUpdate.AutoDisabled")],
        ["disable_command_execute", t("AgentUpdate.CommandsDisabled")],
        ["disable_force_update", t("AgentUpdate.ForceDisabled")],
    ])

    const statusAction = (deliveryId: string) => ({
        label: t("AgentUpdate.CheckStatus"),
        onClick: async () => {
            const progress = toast.loading(t("AgentUpdate.Checking"))
            try {
                const status = await getDashboardUpdate(deliveryId)
                showResult("dashboard", status)
            } catch {
                toast(t("Error"), {
                    description: t("AgentUpdate.StatusUnavailable"),
                    action: statusAction(deliveryId),
                    duration: Infinity,
                    closeButton: true,
                })
            } finally {
                toast.dismiss(progress)
            }
        },
    })

    const showResult = (mode: AgentUpdateMode, resp: ModelForceUpdateResponse) => {
        const summary = [
            {
                label: mode === "agent" ? t("AgentUpdate.Dispatched") : t("AgentUpdate.Installed"),
                ids: resp.success,
            },
            { label: t("AgentUpdate.Pending"), ids: resp.pending },
            { label: t("Failure"), ids: resp.failure },
            { label: t("Offline"), ids: resp.offline },
        ]
            .filter(({ ids }) => ids?.length)
            .map(({ label, ids }) => `${label} [${ids!.join(",")}]`)
            .join(" ")
        const reasons = Object.entries(resp.errors ?? {}).map(([id, reason]) => {
            const setting = /^agent refused the update: (\w+) is set on the agent$/.exec(
                reason,
            )?.[1]
            return `#${id}: ${(setting && refusalReasons.get(setting)) || reason}`
        })
        const pending = !!resp.pending?.length
        toast(pending ? t("AgentUpdate.Pending") : t("Done"), {
            description: [`${t("Results.ForceUpdate")} ${summary}`, ...reasons].join("\n"),
            descriptionClassName: "whitespace-pre-line break-words",
            duration: pending ? Infinity : reasons.length ? 15_000 : undefined,
            closeButton: pending,
            action: pending && resp.delivery_id ? statusAction(resp.delivery_id) : undefined,
        })
    }

    const update = async (mode: AgentUpdateMode) => {
        setUpdating(true)
        // The dashboard answers once the agents have installed the update, or
        // after most of a minute, so the click needs an immediate reaction.
        const progress =
            mode === "dashboard" ? toast.loading(t("AgentUpdate.Delivering")) : undefined
        try {
            const resp = await forceUpdateServer(serverIds, mode)
            if (!resp) throw new Error("invalid server response")
            showResult(mode, resp)
        } catch (error) {
            const unsupported =
                mode === "dashboard" &&
                ((error instanceof FetcherError && [404, 405].includes(error.status)) ||
                    (error instanceof Error && error.message === "invalid server response"))
            toast(t("Error"), {
                description: unsupported
                    ? t("AgentUpdate.Unsupported")
                    : t("Results.UnExpectedError"),
            })
        } finally {
            if (progress !== undefined) toast.dismiss(progress)
            setUpdating(false)
        }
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
