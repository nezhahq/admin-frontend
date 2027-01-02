import { alertList, deleteSelection } from "@/lib/docker-rules"
import { DockerRuleScope } from "@/components/docker-route"
import { swrFetcher } from "@/api/api"
import { ActionButtonGroup } from "@/components/action-button-group"
import { AlertRuleCard } from "@/components/alert-rule"
import { DockerAlert } from "@/components/docker-alert"
import { CopyButton } from "@/components/copy-button"
import { HeaderButtonGroup } from "@/components/header-button-group"
import { NotificationTab } from "@/components/notification-tab"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { selectableTableFeatures } from "@/lib/table"
import { ModelAlertRule, triggerModes } from "@/types"
import { ColumnDef, flexRender, useTable } from "@tanstack/react-table"
import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import useSWR from "swr"

export default function AlertRulePage() {
    return <DockerRuleScope list={RuleList} />
}

function RuleList({ docker }: { docker: boolean }) {
    const { t } = useTranslation()

    const { data, mutate, error, isLoading } = useSWR<ModelAlertRule[]>(
        docker ? alertList : "/api/v1/alert-rule",
        // A successful empty list omits data in the dashboard's JSON envelope.
        async (path: string) => (await swrFetcher<ModelAlertRule[]>(path)) ?? [],
    )

    useEffect(() => {
        if (error) {
            table.resetRowSelection()
            toast(t("Error"), {
                description: t("Results.ErrorFetchingResource", { error: error.message }),
            })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [error])

    const authorized = docker && !!data && !error
    // 列定义必须保持引用稳定：每次渲染都新建的话，单元格渲染函数在 React 眼里是
    // 新组件，整行会被卸载重挂，列表一刷新就把正在填写的编辑弹窗关掉、输入清空。
    const columns: ColumnDef<typeof selectableTableFeatures, ModelAlertRule>[] = useMemo(
        () => [
            {
                id: "select",
                header: ({ table }) => (
                    <Checkbox
                        checked={
                            table.getIsAllPageRowsSelected() ||
                            (table.getIsSomePageRowsSelected() && "indeterminate")
                        }
                        onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
                        aria-label="Select all"
                    />
                ),
                cell: ({ row }) => (
                    <Checkbox
                        checked={row.getIsSelected()}
                        onCheckedChange={(value) => row.toggleSelected(!!value)}
                        aria-label="Select row"
                    />
                ),
                enableHiding: false,
            },
            {
                header: "ID",
                accessorKey: "id",
                accessorFn: (row) => row.id,
            },
            {
                header: t("Name"),
                accessorKey: "name",
                accessorFn: (row) => row.name,
                cell: ({ row }) => {
                    const s = row.original
                    return <div className="max-w-32 whitespace-normal break-words">{s.name}</div>
                },
            },
            {
                header: t("NotifierGroup"),
                accessorKey: "ngroup",
                accessorFn: (row) => row.notification_group_id,
            },
            {
                header: t("TriggerMode"),
                accessorKey: "trigger Mode",
                accessorFn: (row) => triggerModes[row.trigger_mode] || "",
            },
            {
                header: t("Rules"),
                cell: ({ row }) => {
                    const s = row.original
                    return <CopyButton text={JSON.stringify(s.rules)} />
                },
            },
            {
                header: t("TasksToTriggerOnAlert"),
                accessorKey: "failTriggerTasks",
                accessorFn: (row) => row.fail_trigger_tasks,
            },
            {
                header: t("TasksToTriggerAfterRecovery"),
                accessorKey: "recoverTriggerTasks",
                accessorFn: (row) => row.recover_trigger_tasks,
            },
            {
                header: t("Enable"),
                accessorKey: "enable",
                accessorFn: (row) => row.enable,
            },
            {
                id: "actions",
                header: t("Actions"),
                cell: ({ row }) => {
                    const s = row.original
                    return (
                        <ActionButtonGroup
                            key={s.updated_at}
                            className="flex gap-2"
                            delete={{
                                fn: deleteSelection([s]),
                                id: s.id,
                                mutate: mutate,
                            }}
                        >
                            {s.rules?.[0]?.type === "docker" ? <DockerAlert mutate={mutate} data={s} /> : <AlertRuleCard mutate={mutate} data={s} />}
                        </ActionButtonGroup>
                    )
                },
            },
        ],
        [mutate, t],
    )

    const dataCache = useMemo(() => {
        // A downgraded backend may emit a rule type without its condition.
        return (data ?? []).filter(row => !row.rules?.some(r => r.type === "docker" && (!authorized || !("docker" in r && r.docker))))
    }, [data, authorized])

    const table = useTable({
        features: selectableTableFeatures,
        data: dataCache,
        columns,
        // 行标识必须取业务主键：默认按数组下标，删除或翻页后勾选状态会落到
        // 顶上来的另一条记录上，再次批量操作就会误删、误封。
        getRowId: (row) => String(row.id),
    })

    const selection = table.getSelectedRowModel().rows.map(r => r.original)

    return (
        <div className="px-3">
            <div className="flex mt-6 mb-4">
                <NotificationTab className="flex-1 mr-4 sm:max-w-[40%]" />
                <HeaderButtonGroup
                    key={selection.map(r => r.id + ":" + r.updated_at).join(",")}
                    className="flex ml-auto self-end sm:self-auto gap-2 flex-wrap shrink-0"
                    delete={{
                        fn: deleteSelection(selection),
                        id: selection.map(r => r.id),
                        mutate: mutate,
                        clearSelection: () => table.resetRowSelection(),
                    }}
                >
                    {authorized && <DockerAlert mutate={mutate} />}
                    <AlertRuleCard mutate={mutate} />
                </HeaderButtonGroup>
            </div>

            <Table>
                <TableHeader>
                    {table.getHeaderGroups().map((headerGroup) => (
                        <TableRow key={headerGroup.id}>
                            {headerGroup.headers.map((header) => {
                                return (
                                    <TableHead key={header.id} className="text-sm">
                                        {header.isPlaceholder
                                            ? null
                                            : flexRender(
                                                  header.column.columnDef.header,
                                                  header.getContext(),
                                              )}
                                    </TableHead>
                                )
                            })}
                        </TableRow>
                    ))}
                </TableHeader>
                <TableBody>
                    {isLoading ? (
                        <TableRow>
                            <TableCell colSpan={columns.length} className="h-24 text-center">
                                {t("Loading")}...
                            </TableCell>
                        </TableRow>
                    ) : table.getRowModel().rows?.length ? (
                        table.getRowModel().rows.map((row) => (
                            <TableRow key={row.id} data-state={row.getIsSelected() && "selected"}>
                                {row.getVisibleCells().map((cell) => (
                                    <TableCell key={cell.id} className="text-xsm">
                                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))
                    ) : (
                        <TableRow>
                            <TableCell colSpan={columns.length} className="h-24 text-center">
                                {t("NoResults")}
                            </TableCell>
                        </TableRow>
                    )}
                </TableBody>
            </Table>
        </div>
    )
}
