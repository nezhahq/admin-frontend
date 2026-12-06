import { createDDNSProfile, updateDDNSProfile } from "@/api/ddns"
import { DDNSCard, webhookRequestBodyExample, webhookURLExample } from "@/components/ddns"
import ddnsSource from "@/components/ddns.tsx?raw"
import en from "@/locales/en/translation.json"
import zhCN from "@/locales/zh-CN/translation.json"
import zhTW from "@/locales/zh-TW/translation.json"
import type { ModelDDNSProfile } from "@/types"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("sonner", () => ({ toast: vi.fn() }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (key: string, opts?: { url?: string }) => (opts?.url ? `${key} ${opts.url}` : key),
    }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("@/api/ddns", () => ({ createDDNSProfile: vi.fn(), updateDDNSProfile: vi.fn() }))

beforeEach(() => {
    vi.mocked(createDDNSProfile).mockReset().mockResolvedValue(1)
    vi.mocked(updateDDNSProfile).mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

async function openCard(data?: ModelDDNSProfile) {
    render(<DDNSCard data={data} providers={["dummy", "webhook"]} mutate={vi.fn() as never} />)
    await act(async () => {
        fireEvent.click(screen.getAllByRole("button")[0])
    })
}
async function submit() {
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    })
    // Let the async validation and submit handler settle.
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}
const savedProfile = {
    id: 7,
    name: "Example",
    provider: "webhook",
    domains: ["www.example.com"],
    max_retries: 3,
    enable_ipv4: true,
    enable_ipv6: false,
    // Fields the API omits when they are empty: no webhook method or request
    // type was ever chosen, and the saved credential 2 is never sent back.
} as unknown as ModelDDNSProfile

// The placeholders the dashboard's webhook provider replaces
// (pkg/ddns/webhook/webhook.go, formatWebhookString).
const PLACEHOLDERS = ["#ip#", "#domain#", "#type#", "#record#", "#access_id#", "#access_secret#"]
const placeholdersIn = (s: string) => s.match(/#[a-z_]+#/g) ?? []

test("the webhook request body example is a valid template for both request types", () => {
    // JSON type: placeholders are replaced without quotes, so the template
    // must already be valid JSON. Form type: it must be a JSON object.
    const parsed = JSON.parse(webhookRequestBodyExample)
    expect(parsed).toBeTypeOf("object")
    expect(Array.isArray(parsed)).toBe(false)
    for (const p of placeholdersIn(webhookRequestBodyExample)) expect(PLACEHOLDERS).toContain(p)
})

test("the webhook URL example puts placeholders only in query parameter values", () => {
    // The dashboard replaces placeholders only in query parameter values.
    const url = new URL(webhookURLExample.replace(/#/g, "%23"))
    expect(placeholdersIn(decodeURIComponent(url.origin + url.pathname))).toEqual([])
    for (const [name, value] of url.searchParams) {
        expect(placeholdersIn(name)).toEqual([])
        for (const p of placeholdersIn(value)) expect(PLACEHOLDERS).toContain(p)
    }
    expect(placeholdersIn(webhookURLExample).length).toBeGreaterThan(0)
})

test("long hints open from help icons instead of lengthening the form", async () => {
    render(<DDNSCard providers={["dummy", "webhook"]} mutate={vi.fn() as never} />)
    await act(async () => {
        fireEvent.click(screen.getByRole("button"))
    })
    const placeholders = Array.from(document.querySelectorAll("textarea, input"), (el) =>
        el.getAttribute("placeholder"),
    )
    expect(placeholders).toContain(webhookRequestBodyExample)
    expect(placeholders).toContain(webhookURLExample)

    // Only the one-line request body hint is shown under the fields.
    expect(screen.getByText("DDNSForm.RequestBodyShortHint")).toBeTruthy()
    for (const key of [
        "DDNSForm.CredentialIDHint",
        "DDNSForm.MaxRetriesHint",
        "DDNSForm.WebhookURLHint",
        "DDNSForm.PlaceholdersHint",
        "DDNSForm.IPVersionHint",
    ])
        expect(screen.queryByText(key)).toBeNull()

    // One help button per field that has a long hint; they are real buttons,
    // so click, touch and keyboard all open them.
    const helps = screen.getAllByRole("button", { name: "DDNSForm.ShowHelp" })
    expect(helps).toHaveLength(7)
    for (const b of helps) expect(b.getAttribute("type")).toBe("button")

    // The URL help shows the full example and the placeholder list.
    await act(async () => {
        fireEvent.click(helps[3])
    })
    expect(screen.getByText("DDNSForm.WebhookURLHint")).toBeTruthy()
    expect(screen.getByText(`DDNSForm.WebhookURLExample ${webhookURLExample}`)).toBeTruthy()
    expect(screen.getByText("DDNSForm.PlaceholdersHint")).toBeTruthy()
})

test.each([
    ["en", en],
    ["zh-CN", zhCN],
    ["zh-TW", zhTW],
])("%s has text for every DDNS form key and names only real placeholders", (_lang, dict) => {
    const texts = (dict as any).DDNSForm as Record<string, string>
    const used = [...ddnsSource.matchAll(/"DDNSForm\.(\w+)"/g)].map((m) => m[1])
    expect(used.length).toBeGreaterThan(0)
    for (const key of used) expect(texts[key], key).toBeTruthy()
    expect(Object.keys(texts).sort()).toEqual(Object.keys((en as any).DDNSForm).sort())
    for (const text of Object.values(texts))
        for (const p of placeholdersIn(text)) expect(PLACEHOLDERS).toContain(p)
    expect(texts.WebhookURLExample).toContain("{{url}}")
    expect(texts.ShowHelp).toContain("{{field}}")
    // The field name must not run into the surrounding words.
    expect(texts.ShowHelp).toMatch(/(\{\{field\}\}(\s|$))|([:：]\s*\{\{field\}\}$)/)
    expect(placeholdersIn(texts.PlaceholdersHint).sort()).toEqual([...PLACEHOLDERS].sort())
})

test("a new profile defaults to GET and JSON instead of empty selects", async () => {
    await openCard()
    const dialog = screen.getByRole("dialog")
    expect(dialog.textContent).toContain("GET")
    expect(dialog.textContent).toContain("JSON")
    await act(async () => {
        fireEvent.change(screen.getByPlaceholderText("My DDNS Profile"), {
            target: { value: "Example" },
        })
    })
    await submit()
    expect(createDDNSProfile).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createDDNSProfile).mock.calls[0][0]).toMatchObject({
        webhook_method: 1,
        webhook_request_type: 1,
    })
})

test.each([
    ["neither", {}],
    ["only the request type", { webhook_request_type: 1, webhook_request_body: '{"ip":"#ip#"}' }],
    ["only the method", { webhook_method: 2 }],
])(
    "editing a profile saved with %s of method and request type keeps them as saved",
    async (_case, saved) => {
        await openCard({ ...savedProfile, ...saved } as ModelDDNSProfile)
        await submit()
        expect(updateDDNSProfile).toHaveBeenCalledTimes(1)
        const sent = vi.mocked(updateDDNSProfile).mock.calls[0][1]
        expect(sent.webhook_method).toBe((saved as ModelDDNSProfile).webhook_method)
        expect(sent.webhook_request_type).toBe((saved as ModelDDNSProfile).webhook_request_type)
    },
)

test("empty selects show their placeholders when editing", async () => {
    await openCard(savedProfile)
    expect(screen.getByText("DDNSForm.SelectRequestMethod")).toBeTruthy()
    expect(screen.getByText("DDNSForm.SelectRequestType")).toBeTruthy()
    cleanup()
    await openCard({ ...savedProfile, provider: "" } as ModelDDNSProfile)
    expect(screen.getByText("DDNSForm.SelectProvider")).toBeTruthy()
})

test("selects with a saved value show it, not the placeholder", async () => {
    await openCard({
        ...savedProfile,
        webhook_method: 2,
        webhook_request_type: 2,
    } as ModelDDNSProfile)
    expect(screen.queryByText("DDNSForm.SelectRequestMethod")).toBeNull()
    expect(screen.queryByText("DDNSForm.SelectRequestType")).toBeNull()
    const dialog = screen.getByRole("dialog")
    expect(dialog.textContent).toContain("POST")
    expect(dialog.textContent).toContain("Form")
    expect(dialog.textContent).toContain("webhook")
})

test("more than 10 retry attempts is rejected before submitting", async () => {
    await openCard(savedProfile)
    const retries = screen.getByDisplayValue("3")
    expect(retries.getAttribute("max")).toBe("10")
    // The browser already refuses to submit past max; drop it to check that
    // the form's own validation rejects the value as well.
    retries.removeAttribute("max")
    await act(async () => {
        fireEvent.change(retries, { target: { value: "11" } })
    })
    await submit()
    expect(updateDDNSProfile).not.toHaveBeenCalled()
    await act(async () => {
        fireEvent.change(retries, { target: { value: "10" } })
    })
    await submit()
    expect(updateDDNSProfile).toHaveBeenCalledTimes(1)
    expect(vi.mocked(updateDDNSProfile).mock.calls[0][1]).toMatchObject({ max_retries: 10 })
})

test("fields the dashboard does not send back say so in their placeholder when editing", async () => {
    const placeholders = () =>
        Array.from(document.querySelectorAll("input, textarea"), (el) =>
            el.getAttribute("placeholder"),
        )
    await openCard()
    // New profiles show the examples.
    expect(placeholders()).not.toContain("DDNSForm.KeepSavedValue")
    expect(placeholders()).toContain(webhookURLExample)
    expect(placeholders()).toContain(webhookRequestBodyExample)
    cleanup()
    await openCard(savedProfile)
    // Credential 2, webhook URL, request headers and request body.
    expect(placeholders().filter((p) => p === "DDNSForm.KeepSavedValue")).toHaveLength(4)
    expect(placeholders()).not.toContain(webhookURLExample)
    expect(placeholders()).not.toContain(webhookRequestBodyExample)
    // No extra line under a field.
    expect(screen.queryByText("DDNSForm.KeepSavedValue")).toBeNull()
})
