import FrontendsPage from "@/routes/frontends"
import { cleanup, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ swr: vi.fn() }))

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ profile: { role: 0 }, loading: false }) }))
vi.mock("@/components/settings-tab", () => ({ SettingsTab: () => null }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("swr", () => ({ default: mocks.swr, mutate: vi.fn() }))

function status(userTemplate: string) {
    return {
        data: {
            user_template: userTemplate,
            admin_template: "admin-dist",
            templates: [
                {
                    path: "user-dist",
                    name: "Built-in",
                    repository: "https://github.com/a/b",
                    version: "v1",
                    is_official: true,
                },
                {
                    path: "community",
                    name: "Community site",
                    repository: "https://github.com/c/d",
                    version: "v2",
                    custom: true,
                },
            ],
        },
        mutate: vi.fn(),
    }
}

beforeEach(() => mocks.swr.mockReset())
afterEach(cleanup)

function renderPage() {
    render(
        <MemoryRouter>
            <FrontendsPage />
        </MemoryRouter>,
    )
}

test("each frontend says whether it is official or from the community", () => {
    mocks.swr.mockReturnValue(status("user-dist"))
    renderPage()
    expect(screen.getByTestId("frontend-origin-user-dist").textContent).toBe("Official")
    expect(screen.getByTestId("frontend-origin-community").textContent).toBe("Community")
    expect(screen.queryByText("CommunityThemeWarning")).toBeNull()
})

test("an active community frontend carries the warning moved from system settings", () => {
    mocks.swr.mockReturnValue(status("community"))
    renderPage()
    expect(screen.getByRole("alert").textContent).toContain("CommunityThemeWarning")
})
