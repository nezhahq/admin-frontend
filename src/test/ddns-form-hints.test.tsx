import { DDNSCard, webhookRequestBodyExample, webhookURLExample } from "@/components/ddns"
import ddnsSource from "@/components/ddns.tsx?raw"
import en from "@/locales/en/translation.json"
import zhCN from "@/locales/zh-CN/translation.json"
import zhTW from "@/locales/zh-TW/translation.json"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

vi.mock("sonner", () => ({ toast: vi.fn() }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (key: string, opts?: { url?: string }) => (opts?.url ? `${key} ${opts.url}` : key),
    }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("@/api/ddns", () => ({ createDDNSProfile: vi.fn(), updateDDNSProfile: vi.fn() }))

afterEach(cleanup)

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

test("the form shows the example and the hints", async () => {
    render(<DDNSCard providers={["dummy", "webhook"]} mutate={vi.fn() as never} />)
    await act(async () => {
        fireEvent.click(screen.getByRole("button"))
    })
    const placeholders = Array.from(document.querySelectorAll("textarea"), (el) =>
        el.getAttribute("placeholder"),
    )
    expect(placeholders).toContain(webhookRequestBodyExample)
    // The URL example is longer than the input, so the hint shows it in full.
    expect(screen.getByText(`DDNSForm.WebhookURLExample ${webhookURLExample}`)).toBeTruthy()
    for (const key of [
        "DDNSForm.CredentialIDHint",
        "DDNSForm.CredentialSecretHint",
        "DDNSForm.MaxRetriesHint",
        "DDNSForm.WebhookURLHint",
        "DDNSForm.HeadersHint",
        "DDNSForm.RequestBodyHint",
        "DDNSForm.PlaceholdersHint",
        "DDNSForm.IPVersionHint",
    ])
        expect(screen.getByText(key)).toBeTruthy()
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
    expect(placeholdersIn(texts.PlaceholdersHint).sort()).toEqual([...PLACEHOLDERS].sort())
})
