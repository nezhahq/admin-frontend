import { SettingsTab } from "@/components/settings-tab"
import { cleanup, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ auth: { profile: { role: 0 } as { role: number } } }))

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))

afterEach(cleanup)

function renderNav(path = "/dashboard/settings") {
    return render(
        <MemoryRouter initialEntries={[path]}>
            <SettingsTab />
        </MemoryRouter>,
    )
}

test("admins get every settings page as links in three groups on one scrollable row", () => {
    mocks.auth = { profile: { role: 0 } }
    renderNav()
    const nav = screen.getByRole("navigation")
    const groups = within(nav).getAllByRole("group")
    expect(
        groups.map((g) =>
            within(g)
                .getAllByRole("link")
                .map((a) => a.getAttribute("href")),
        ),
    ).toEqual([
        [
            "/dashboard/settings",
            "/dashboard/settings/frontends",
            "/dashboard/settings/backup",
            "/dashboard/settings/database",
        ],
        ["/dashboard/settings/user", "/dashboard/settings/online-user", "/dashboard/settings/waf"],
        ["/dashboard/settings/api-tokens", "/dashboard/settings/mcp-oauth"],
    ])
    // Labels stay on one line and the row scrolls instead of squeezing them.
    expect(nav.className).toContain("overflow-x-auto")
    for (const link of within(nav).getAllByRole("link")) {
        expect(link.className).toContain("whitespace-nowrap")
    }
})

test("only the current page is marked, the settings root does not match its children", () => {
    mocks.auth = { profile: { role: 0 } }
    renderNav("/dashboard/settings/backup")
    const current = screen
        .getAllByRole("link")
        .filter((a) => a.getAttribute("aria-current") === "page")
    expect(current.map((a) => a.getAttribute("href"))).toEqual(["/dashboard/settings/backup"])
})

test("members only see their two pages, without group dividers", () => {
    mocks.auth = { profile: { role: 1 } }
    renderNav("/dashboard/settings/api-tokens")
    const nav = screen.getByRole("navigation")
    expect(within(nav).getAllByRole("group")).toHaveLength(1)
    expect(
        within(nav)
            .getAllByRole("link")
            .map((a) => a.getAttribute("href")),
    ).toEqual(["/dashboard/settings/api-tokens", "/dashboard/settings/mcp-oauth"])
    expect(nav.querySelector('a[href="/dashboard/settings/database"]')).toBeNull()
})
