import { createDDNSProfile, updateDDNSProfile } from "@/api/ddns"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog"
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { IconButton } from "@/components/xui/icon-button"
import { conv } from "@/lib/utils"
import { asOptionalField } from "@/lib/utils"
import { ModelDDNSProfile } from "@/types"
import { ddnsRequestTypes, ddnsTypes } from "@/types"
import { zodResolver } from "@hookform/resolvers/zod"
import { CircleHelp } from "lucide-react"
import { ReactNode, useState } from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { KeyedMutator } from "swr"
import { z } from "zod"

import { Textarea } from "./ui/textarea"

// Example webhook URL. It is longer than the input, so the hint below shows
// it in full as well.
export const webhookURLExample =
    "https://ddns.example.com/update?hostname=#domain#&type=#record#&ip=#ip#"

// Example request body for the webhook provider. It must stay valid JSON: the
// dashboard substitutes placeholders without adding quotes (JSON type), and
// parses the template as a JSON object (Form type).
export const webhookRequestBodyExample = `{
  "ip": "#ip#",
  "domain": "#domain#"
}`

// Defaults for new profiles only. Both fields are optional in the API, and the
// selects used to start empty: a webhook saved that way fails every update,
// since without a request type the dashboard rejects any method other than GET
// and DELETE, and an empty method is sent as GET. GET (what an empty method
// already meant) and JSON are also the notifier form's defaults. Saved profiles
// keep what they have: filling in only the missing one of the two would change
// how an existing webhook is sent (an empty method with a JSON body is sent as
// GET with that body, an explicit GET sends none).
const defaultWebhookMethod = 1 // GET, see ddnsTypes
const defaultWebhookRequestType = 1 // JSON, see ddnsRequestTypes

// Select value for a form field. An unset field must stay undefined so the
// select shows its placeholder; `${undefined}` would select the nonexistent
// item "undefined" and leave the select blank.
const selectValue = (v: unknown) =>
    v === undefined || v === null || v === "" ? undefined : String(v)

// Help icon next to a field label. The text opens on click (or Enter/Space),
// so it also works on touch screens and with the keyboard.
const FieldHelp = ({ label, children }: { label: string; children: ReactNode }) => (
    <Popover>
        <PopoverTrigger asChild>
            <button
                type="button"
                aria-label={label}
                className="inline-flex items-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <CircleHelp className="h-4 w-4" />
            </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 space-y-2 text-sm">
            {children}
        </PopoverContent>
    </Popover>
)

interface DDNSCardProps {
    data?: ModelDDNSProfile
    providers: string[]
    mutate: KeyedMutator<ModelDDNSProfile[]>
}

const ddnsFormSchema = z.object({
    max_retries: z.coerce.number().int().min(1).max(10),
    enable_ipv4: asOptionalField(z.boolean()),
    enable_ipv6: asOptionalField(z.boolean()),
    name: z.string().min(1),
    provider: z.string(),
    domains: z.array(z.string()),
    domains_raw: z.string(),
    access_id: asOptionalField(z.string()),
    access_secret: asOptionalField(z.string()),
    webhook_url: asOptionalField(z.string().url()),
    webhook_method: asOptionalField(z.coerce.number().int().min(1).max(255)),
    webhook_request_type: asOptionalField(z.coerce.number().int().min(1).max(255)),
    webhook_request_body: asOptionalField(z.string()),
    webhook_headers: asOptionalField(z.string()),
})

type DDNSFormInput = z.input<typeof ddnsFormSchema>
type DDNSFormData = z.output<typeof ddnsFormSchema>

export const DDNSCard: React.FC<DDNSCardProps> = ({ data, providers, mutate }) => {
    const { t } = useTranslation()
    // The dashboard does not send these four saved values back, and leaving
    // them empty on edit keeps them. Say so in the empty field itself.
    const keepHint = t("DDNSForm.KeepSavedValue")
    // 表单要显示的值。打开编辑弹窗时会用它重置表单（见 handleOpenChange）。
    const formValuesOf = (source: typeof data) =>
        source
            ? {
                  max_retries: source.max_retries ?? 3,
                  enable_ipv4: source.enable_ipv4 ?? false,
                  enable_ipv6: source.enable_ipv6 ?? false,
                  name: source.name ?? "",
                  provider: source.provider ?? "dummy",
                  domains: source.domains ?? [],
                  domains_raw: conv.arrToStr(source.domains ?? []),
                  access_id: source.access_id ?? "",
                  access_secret: source.access_secret ?? "",
                  webhook_url: source.webhook_url ?? "",
                  webhook_method: source.webhook_method,
                  webhook_request_type: source.webhook_request_type,
                  webhook_request_body: source.webhook_request_body ?? "",
                  webhook_headers: source.webhook_headers ?? "",
              }
            : {
                  max_retries: 3,
                  enable_ipv4: false,
                  enable_ipv6: false,
                  name: "",
                  provider: "dummy",
                  domains: [],
                  domains_raw: "",
                  access_id: "",
                  access_secret: "",
                  webhook_url: "",
                  webhook_method: defaultWebhookMethod,
                  webhook_request_type: defaultWebhookRequestType,
                  webhook_request_body: "",
                  webhook_headers: "",
              }

    const form = useForm<DDNSFormInput, unknown, DDNSFormData>({
        resolver: zodResolver(ddnsFormSchema),
        defaultValues: formValuesOf(data),
        resetOptions: {
            keepDefaultValues: false,
        },
    })

    const [open, setOpen] = useState(false)

    // 编辑弹窗每次打开都要用当前这一行的数据重置表单。表单的初始值只在组件挂载时
    // 读取一次，而这个组件会跨列表刷新一直存活：不重置的话，保存后再打开看到的
    // 还是修改前的旧值，直接保存就把新数据盖回去了。
    const handleOpenChange = (nextOpen: boolean) => {
        if (nextOpen && data) {
            form.reset(formValuesOf(data))
        }
        setOpen(nextOpen)
    }

    const onSubmit = async (values: DDNSFormData) => {
        try {
            values.domains = conv.strToArr(values.domains_raw)
            if (data?.id) {
                await updateDDNSProfile(data.id, values)
            } else {
                await createDDNSProfile(values)
            }
        } catch (e) {
            console.error(e)
            toast(t("Error"), {
                description: t("Results.UnExpectedError"),
            })
            return
        }
        setOpen(false)
        await mutate()
        form.reset()
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger asChild>
                {data ? <IconButton variant="outline" icon="edit" /> : <IconButton icon="plus" />}
            </DialogTrigger>
            <DialogContent className="sm:max-w-xl">
                <ScrollArea className="max-h-[calc(100dvh-5rem)] p-3">
                    <div className="items-center mx-1">
                        <DialogHeader>
                            <DialogTitle>{data ? t("EditDDNS") : t("CreateDDNS")}</DialogTitle>
                            <DialogDescription />
                        </DialogHeader>
                        <Form {...form}>
                            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-2 my-2">
                                <FormField
                                    control={form.control}
                                    name="name"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("Name")}</FormLabel>
                                            <FormControl>
                                                <Input placeholder="My DDNS Profile" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="provider"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("Provider")}</FormLabel>
                                            <Select
                                                onValueChange={field.onChange}
                                                defaultValue={selectValue(field.value)}
                                            >
                                                <FormControl>
                                                    <SelectTrigger>
                                                        <SelectValue
                                                            placeholder={t(
                                                                "DDNSForm.SelectProvider",
                                                            )}
                                                        />
                                                    </SelectTrigger>
                                                </FormControl>
                                                <SelectContent>
                                                    {providers.map((v, i) => (
                                                        <SelectItem key={i} value={v}>
                                                            {v}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="domains_raw"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {t("Domains") + t("SeparateWithComma")}
                                            </FormLabel>
                                            <FormControl>
                                                <Input placeholder="www.example.com" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="access_id"
                                    render={({ field }) => (
                                        <FormItem>
                                            <div className="flex items-center gap-1.5">
                                                <FormLabel>{t("Credential")} 1</FormLabel>
                                                <FieldHelp
                                                    label={t("DDNSForm.ShowHelp", {
                                                        field: `${t("Credential")} 1`,
                                                    })}
                                                >
                                                    <p>{t("DDNSForm.CredentialIDHint")}</p>
                                                </FieldHelp>
                                            </div>
                                            <FormControl>
                                                <Input placeholder="Token ID" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="access_secret"
                                    render={({ field }) => (
                                        <FormItem>
                                            <div className="flex items-center gap-1.5">
                                                <FormLabel>{t("Credential")} 2</FormLabel>
                                                <FieldHelp
                                                    label={t("DDNSForm.ShowHelp", {
                                                        field: `${t("Credential")} 2`,
                                                    })}
                                                >
                                                    <p>{t("DDNSForm.CredentialSecretHint")}</p>
                                                </FieldHelp>
                                            </div>
                                            <FormControl>
                                                <Input
                                                    placeholder={data ? keepHint : "Token Secret"}
                                                    {...field}
                                                />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="max_retries"
                                    render={({ field }) => {
                                        const { value, ...fieldProps } = field
                                        return (
                                            <FormItem>
                                                <div className="flex items-center gap-1.5">
                                                    <FormLabel>
                                                        {t("MaximumRetryAttempts")}
                                                    </FormLabel>
                                                    <FieldHelp
                                                        label={t("DDNSForm.ShowHelp", {
                                                            field: t("MaximumRetryAttempts"),
                                                        })}
                                                    >
                                                        <p>{t("DDNSForm.MaxRetriesHint")}</p>
                                                    </FieldHelp>
                                                </div>
                                                <FormControl>
                                                    <Input
                                                        type="number"
                                                        min={1}
                                                        max={10}
                                                        placeholder="3"
                                                        value={String(value ?? "")}
                                                        {...fieldProps}
                                                    />
                                                </FormControl>
                                                <FormMessage />
                                            </FormItem>
                                        )
                                    }}
                                />
                                <FormField
                                    control={form.control}
                                    name="webhook_url"
                                    render={({ field }) => (
                                        <FormItem>
                                            <div className="flex items-center gap-1.5">
                                                <FormLabel>Webhook URL</FormLabel>
                                                <FieldHelp
                                                    label={t("DDNSForm.ShowHelp", {
                                                        field: "Webhook URL",
                                                    })}
                                                >
                                                    <p>{t("DDNSForm.WebhookURLHint")}</p>
                                                    <p className="break-all">
                                                        {t("DDNSForm.WebhookURLExample", {
                                                            url: webhookURLExample,
                                                        })}
                                                    </p>
                                                    <p>{t("DDNSForm.PlaceholdersHint")}</p>
                                                </FieldHelp>
                                            </div>
                                            <FormControl>
                                                <Input
                                                    placeholder={
                                                        data ? keepHint : webhookURLExample
                                                    }
                                                    {...field}
                                                />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="webhook_method"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>Webhook {t("RequestMethod")}</FormLabel>
                                            <Select
                                                onValueChange={field.onChange}
                                                defaultValue={selectValue(field.value)}
                                            >
                                                <FormControl>
                                                    <SelectTrigger>
                                                        <SelectValue
                                                            placeholder={t(
                                                                "DDNSForm.SelectRequestMethod",
                                                            )}
                                                        />
                                                    </SelectTrigger>
                                                </FormControl>
                                                <SelectContent>
                                                    {Object.entries(ddnsTypes).map(([k, v]) => (
                                                        <SelectItem key={k} value={k}>
                                                            {v}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="webhook_request_type"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>Webhook {t("RequestType")}</FormLabel>
                                            <Select
                                                onValueChange={field.onChange}
                                                defaultValue={selectValue(field.value)}
                                            >
                                                <FormControl>
                                                    <SelectTrigger>
                                                        <SelectValue
                                                            placeholder={t(
                                                                "DDNSForm.SelectRequestType",
                                                            )}
                                                        />
                                                    </SelectTrigger>
                                                </FormControl>
                                                <SelectContent>
                                                    {Object.entries(ddnsRequestTypes).map(
                                                        ([k, v]) => (
                                                            <SelectItem key={k} value={k}>
                                                                {v}
                                                            </SelectItem>
                                                        ),
                                                    )}
                                                </SelectContent>
                                            </Select>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="webhook_headers"
                                    render={({ field }) => (
                                        <FormItem>
                                            <div className="flex items-center gap-1.5">
                                                <FormLabel>Webhook {t("RequestHeader")}</FormLabel>
                                                <FieldHelp
                                                    label={t("DDNSForm.ShowHelp", {
                                                        field: `Webhook ${t("RequestHeader")}`,
                                                    })}
                                                >
                                                    <p>{t("DDNSForm.HeadersHint")}</p>
                                                </FieldHelp>
                                            </div>
                                            <FormControl>
                                                <Textarea
                                                    className="resize-y"
                                                    placeholder={
                                                        data
                                                            ? keepHint
                                                            : '{"User-Agent":"Nezha-Agent"}'
                                                    }
                                                    {...field}
                                                />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="webhook_request_body"
                                    render={({ field }) => (
                                        <FormItem>
                                            <div className="flex items-center gap-1.5">
                                                <FormLabel>Webhook {t("RequestBody")}</FormLabel>
                                                <FieldHelp
                                                    label={t("DDNSForm.ShowHelp", {
                                                        field: `Webhook ${t("RequestBody")}`,
                                                    })}
                                                >
                                                    <p>{t("DDNSForm.RequestBodyHint")}</p>
                                                    <p>{t("DDNSForm.PlaceholdersHint")}</p>
                                                </FieldHelp>
                                            </div>
                                            <FormControl>
                                                <Textarea
                                                    className="resize-y"
                                                    placeholder={
                                                        data ? keepHint : webhookRequestBodyExample
                                                    }
                                                    {...field}
                                                />
                                            </FormControl>
                                            <FormDescription>
                                                {t("DDNSForm.RequestBodyShortHint")}
                                            </FormDescription>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="enable_ipv4"
                                    render={({ field }) => (
                                        <FormItem className="flex items-center space-x-2">
                                            <FormControl>
                                                <div className="flex items-center gap-2">
                                                    <Checkbox
                                                        checked={field.value === true}
                                                        onCheckedChange={field.onChange}
                                                    />
                                                    <Label className="text-sm">
                                                        {t("Enable")} IPv4
                                                    </Label>
                                                    <FieldHelp
                                                        label={t("DDNSForm.ShowHelp", {
                                                            field: "IPv4/IPv6",
                                                        })}
                                                    >
                                                        <p>{t("DDNSForm.IPVersionHint")}</p>
                                                    </FieldHelp>
                                                </div>
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="enable_ipv6"
                                    render={({ field }) => (
                                        <FormItem className="flex items-center space-x-2">
                                            <FormControl>
                                                <div className="flex items-center gap-2">
                                                    <Checkbox
                                                        checked={field.value === true}
                                                        onCheckedChange={field.onChange}
                                                    />
                                                    <Label className="text-sm">
                                                        {t("Enable")} IPv6
                                                    </Label>
                                                </div>
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <DialogFooter className="justify-end">
                                    <DialogClose asChild>
                                        <Button type="button" className="my-2" variant="secondary">
                                            {t("Close")}
                                        </Button>
                                    </DialogClose>
                                    <Button type="submit" className="my-2">
                                        {t("Confirm")}
                                    </Button>
                                </DialogFooter>
                            </form>
                        </Form>
                    </div>
                </ScrollArea>
            </DialogContent>
        </Dialog>
    )
}
