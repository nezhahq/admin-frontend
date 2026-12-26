import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { isHighPrivilegeScope } from "../api/api-tokens"

const mocks = vi.hoisted(() => ({
    auth: { profile: { role: 0 } as { role: number } },
    swr: vi.fn(),
}))

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }))
vi.mock("@/components/settings-tab", () => ({ SettingsTab: () => null }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("swr", () => ({ default: mocks.swr }))

beforeEach(() => {
    mocks.auth = { profile: { role: 0 } }
    mocks.swr.mockReturnValue({
        data: [
            {
                id: 1,
                name: "automation",
                scopes: ["nezha:server:read", "nezha:admin:*"],
                created_at: "2026-01-01T00:00:00Z",
            },
        ],
        mutate: vi.fn(),
        isLoading: false,
    })
})

afterEach(cleanup)

async function renderPage() {
    const { default: ApiTokensPage } = await import("@/routes/api-tokens")
    return render(
        <MemoryRouter>
            <ApiTokensPage />
        </MemoryRouter>,
    )
}

test("only nezha:admin:* and nezha:* are high privilege", () => {
    expect(isHighPrivilegeScope("nezha:admin:*")).toBe(true)
    expect(isHighPrivilegeScope("nezha:*")).toBe(true)
    expect(isHighPrivilegeScope("nezha:server:*")).toBe(false)
    expect(isHighPrivilegeScope("nezha:admin:read")).toBe(false)
})

test("high-privilege scopes stand out in the token list", async () => {
    await renderPage()
    const admin = screen.getByText("nezha:admin:*").closest("[data-privilege]")
    expect(admin?.getAttribute("data-privilege")).toBe("high")
    expect(admin?.className).toContain("text-destructive")
    const normal = screen.getByText("nezha:server:read").closest("[data-privilege]")
    expect(normal?.getAttribute("data-privilege")).toBe("normal")
})

test("the create dialog keeps high-privilege scopes in their own section and warns once one is picked", async () => {
    await renderPage()
    fireEvent.click(screen.getByRole("button", { name: "CreateApiToken" }))
    const section = screen.getByRole("group", { name: "ApiTokenHighPrivilegeSection" })
    expect(within(section).getByText("nezha:admin:*")).toBeTruthy()
    expect(within(section).getByText("nezha:*")).toBeTruthy()
    // They are not repeated in the ordinary list.
    expect(screen.getAllByText("nezha:admin:*")).toHaveLength(2) // table chip + section
    expect(screen.queryByText("ApiTokenHighPrivilegeWarning")).toBeNull()

    fireEvent.click(within(section).getAllByRole("checkbox")[0])
    expect(screen.getByRole("alert").textContent).toContain("ApiTokenHighPrivilegeWarning")
})

test("members see the high-privilege section disabled", async () => {
    mocks.auth = { profile: { role: 1 } }
    await renderPage()
    fireEvent.click(screen.getByRole("button", { name: "CreateApiToken" }))
    const section = screen.getByRole("group", { name: "ApiTokenHighPrivilegeSection" })
    for (const box of within(section).getAllByRole("checkbox")) {
        expect(box.hasAttribute("disabled")).toBe(true)
    }
})

test("the token dialog explains file and DDNS access without adding write permission", async () => {
    await renderPage()
    fireEvent.click(screen.getByRole("button", { name: "CreateApiToken" }))
    const dialog = within(screen.getByRole("dialog"))
    const read = dialog.getByRole("checkbox", {
        name: /nezha:server:read.*MCPOAuth.FileAccessHint/,
    })
    const write = dialog.getByRole("checkbox", {
        name: /nezha:server:write.*ApiTokenServerDDNSHint/,
    })
    expect(read.closest("label")?.textContent).not.toContain("read files")
    fireEvent.click(read)
    expect(read.getAttribute("aria-checked")).toBe("true")
    expect(write.getAttribute("aria-checked")).toBe("false")

    const ids = dialog.getByLabelText("ApiTokenServerIDs")
    expect(dialog.queryByText("ApiTokenServerIDsHint")).toBeNull()
    fireEvent.change(ids, { target: { value: "7" } })
    expect(dialog.getByText("ApiTokenServerIDsHint")).toBeTruthy()
    fireEvent.change(ids, { target: { value: "  " } })
    expect(dialog.queryByText("ApiTokenServerIDsHint")).toBeNull()
})
