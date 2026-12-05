import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("sonner", () => ({ toast: () => undefined }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (k: string) => k,
        i18n: { language: "zh-CN", changeLanguage: () => undefined },
    }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
    Trans: ({ children }: { children?: React.ReactNode }) => children ?? null,
}))
vi.mock("@/hooks/useAuth", () => ({
    useAuth: () => ({ profile: { id: 1, role: 0 }, loading: false }),
}))
vi.mock("@/components/settings-tab", () => ({ SettingsTab: () => null }))

const config = {
    config: {
        site_name: "Nezha",
        language: "zh-CN",
        user_template: "community-theme",
        cover: 1,
        ip_change_notification_group_id: 0,
        online_stats_days: 7,
    },
    frontend_templates: [
        { path: "user-dist", name: "Official", author: "nezhahq", is_official: true },
        { path: "community-theme", name: "Community Theme", author: "someone", is_official: false },
    ],
}
vi.mock("@/hooks/useSetting", () => ({ default: () => ({ data: config, mutate: vi.fn() }) }))
vi.mock("@/hooks/useNotfication", () => ({ useNotification: () => ({ notifierGroup: [] }) }))

const updateSettings = vi.fn()
vi.mock("@/api/settings", () => ({
    updateSettings: (...args: unknown[]) => updateSettings(...args),
}))

beforeEach(() => updateSettings.mockReset().mockResolvedValue(undefined))
afterEach(() => {
    document.body.innerHTML = ""
})

async function renderPage() {
    const { default: SettingsPage } = await import("@/routes/settings")
    await act(async () => {
        render(
            <MemoryRouter>
                <SettingsPage />
            </MemoryRouter>,
        )
    })
}

test("system settings show the active theme and send users to the frontend page to change it", async () => {
    await renderPage()
    expect(screen.queryByText("SelectTheme")).toBeNull()
    const summary = screen.getByTestId("settings-user-theme")
    expect(summary.textContent).toContain("Community Theme")
    expect(summary.textContent).toContain("Community")
    const link = screen.getByRole("link", { name: "FrontendManager.ManageThemes" })
    expect(link.getAttribute("href")).toBe("/dashboard/settings/frontends")
})

test("saving system settings keeps the theme chosen on the frontend page", async () => {
    await renderPage()
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /Confirm|Submit|Save/i }))
    })
    await waitFor(() => expect(updateSettings).toHaveBeenCalled())
    expect(updateSettings.mock.calls[0][0].user_template).toBe("community-theme")
})
