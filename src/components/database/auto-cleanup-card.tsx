import {
    AUTO_RETENTION_DEFAULT_DAYS,
    AUTO_RETENTION_MAX_DAYS,
    AUTO_RETENTION_MIN_DAYS,
    RETENTION_FULL_CHART_DAYS,
    parseAutoRetentionDays,
    setHistoryRetention,
} from "@/api/database"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { ReactNode, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { toast } from "sonner"

interface AutoCleanupCardProps {
    /** The saved retention, 0 when off. Remount (key) the card when it changes. */
    savedDays: number
    /** False with TSDB enabled: the setting cannot apply, so it is shown disabled. */
    historyAvailable: boolean
    /** Rows deleted so far while an automatic cleanup runs, undefined otherwise. */
    runningRows?: number
    /** The result of the last automatic cleanup, if any. */
    result?: ReactNode
    onSaved: (days: number) => void
    errorText: (e: unknown) => string
}

/**
 * The daily automatic cleanup of service history: off by default, or a
 * retention of 7-3650 days. Saving does not delete anything right away; the
 * next scheduled run does.
 */
export function AutoCleanupCard({
    savedDays,
    historyAvailable,
    runningRows,
    result,
    onSaved,
    errorText,
}: AutoCleanupCardProps) {
    const { t } = useTranslation()
    const [enabled, setEnabled] = useState(savedDays > 0)
    const [input, setInput] = useState(
        String(savedDays > 0 ? savedDays : AUTO_RETENTION_DEFAULT_DAYS),
    )
    const [confirming, setConfirming] = useState(false)
    const [saving, setSaving] = useState(false)

    // A confirmation opened for a non-zero retention no longer applies once the
    // history leaves SQLite: close it instead of leaving a request that the
    // server would reject.
    useEffect(() => {
        if (!historyAvailable) setConfirming(false)
    }, [historyAvailable])

    // With the history outside SQLite (TSDB) a saved retention never runs, but
    // it would come back if the history returned to SQLite: only turning it off
    // is allowed, which the server accepts in that state.
    const offOnly = !historyAvailable && savedDays > 0
    const locked = (!historyAvailable && !offOnly) || saving

    const parsed = parseAutoRetentionDays(input)
    // null: an invalid number of days while switched on.
    const draft = enabled ? parsed : 0
    // Without SQLite history the server only accepts 0, so a non-zero draft
    // left over from before the history became unavailable cannot be saved.
    const allowed = draft !== null && (historyAvailable || draft === 0)
    const dirty = allowed && draft !== savedDays
    const range = { min: AUTO_RETENTION_MIN_DAYS, max: AUTO_RETENTION_MAX_DAYS }

    async function save(days: number) {
        if (days !== 0 && !historyAvailable) return
        setSaving(true)
        try {
            await setHistoryRetention(days)
            toast.success(
                days > 0 ? t("Database.AutoCleanup.Saved") : t("Database.AutoCleanup.Disabled"),
            )
            onSaved(days)
        } catch (e) {
            toast.error(t("Error"), { description: errorText(e) })
        } finally {
            setSaving(false)
            setConfirming(false)
        }
    }

    function onSave() {
        if (draft === null || !dirty) return
        // Turning off deletes nothing: no confirmation.
        if (draft === 0) void save(0)
        else setConfirming(true)
    }

    return (
        <Card data-testid="database-auto-cleanup">
            <CardHeader>
                <CardTitle className="text-lg">{t("Database.AutoCleanup.Title")}</CardTitle>
                <CardDescription>{t("Database.AutoCleanup.Description")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {!historyAvailable && (
                    <p
                        className="text-muted-foreground text-sm"
                        data-testid="database-auto-unavailable"
                    >
                        {t("Database.AutoCleanup.Unavailable")}
                    </p>
                )}
                <p className="text-sm" data-testid="database-auto-status">
                    {offOnly
                        ? t("Database.AutoCleanup.StatusInactive", { days: savedDays })
                        : savedDays > 0
                          ? t("Database.AutoCleanup.StatusOn", { days: savedDays })
                          : t("Database.AutoCleanup.StatusOff")}
                </p>
                <fieldset disabled={locked} className="space-y-3">
                    <div className="flex items-center gap-3">
                        <Switch
                            id="database-auto-enabled"
                            checked={enabled}
                            disabled={locked}
                            onCheckedChange={setEnabled}
                        />
                        <Label htmlFor="database-auto-enabled">
                            {t("Database.AutoCleanup.Enable")}
                        </Label>
                    </div>
                    {enabled && (
                        <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                <Label htmlFor="database-auto-days">
                                    {t("Database.AutoCleanup.Retention")}
                                </Label>
                                <Input
                                    id="database-auto-days"
                                    type="number"
                                    inputMode="numeric"
                                    className="w-32"
                                    min={AUTO_RETENTION_MIN_DAYS}
                                    max={AUTO_RETENTION_MAX_DAYS}
                                    step={1}
                                    disabled={offOnly}
                                    value={input}
                                    onChange={(e) => setInput(e.target.value)}
                                    placeholder={t("Database.Cleanup.CustomDays", range)}
                                />
                                <span className="text-muted-foreground">
                                    {t("Database.AutoCleanup.DaysUnit")}
                                </span>
                            </div>
                            {parsed === null && (
                                <p className="text-destructive text-sm" role="alert">
                                    {t("Database.Cleanup.InvalidDays", range)}
                                </p>
                            )}
                            {parsed !== null && parsed < RETENTION_FULL_CHART_DAYS && (
                                <p
                                    className="text-sm text-amber-600"
                                    data-testid="database-auto-short-retention"
                                >
                                    {t("Database.AutoCleanup.ShortRetention", { days: parsed })}
                                </p>
                            )}
                            <p className="text-muted-foreground text-sm">
                                {t("Database.AutoCleanup.Irreversible")}
                            </p>
                        </div>
                    )}
                    <Button disabled={!dirty || saving} onClick={onSave}>
                        {saving ? t("Loading") + "..." : t("Database.AutoCleanup.Save")}
                    </Button>
                </fieldset>
                {runningRows !== undefined && (
                    <p className="text-sm" data-testid="database-auto-running">
                        {t("Database.AutoCleanup.Running", {
                            rows: runningRows.toLocaleString(),
                        })}
                    </p>
                )}
                {result}
            </CardContent>
            <AlertDialog
                open={confirming}
                onOpenChange={(open) => {
                    if (!open && !saving) setConfirming(false)
                }}
            >
                <AlertDialogContent data-testid="database-auto-confirm">
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {t("Database.AutoCleanup.ConfirmTitle")}
                        </AlertDialogTitle>
                        <AlertDialogDescription asChild>
                            <div className="space-y-2">
                                <p>
                                    {t("Database.AutoCleanup.ConfirmDescription", {
                                        days: draft ?? 0,
                                    })}
                                </p>
                                <p>{t("Database.Confirm.Irreversible")}</p>
                                <p>
                                    <Link to="/dashboard/settings/backup" className="underline">
                                        {t("Database.Confirm.GoBackup")}
                                    </Link>
                                </p>
                            </div>
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={saving}>{t("Cancel")}</AlertDialogCancel>
                        <Button
                            variant="destructive"
                            disabled={saving || !allowed}
                            onClick={() => allowed && draft !== null && void save(draft)}
                        >
                            {saving ? t("Loading") + "..." : t("Database.AutoCleanup.ConfirmRun")}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </Card>
    )
}
