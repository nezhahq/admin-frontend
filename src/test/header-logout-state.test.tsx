import Header from "@/components/header"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
    desktop: true,
    loggingOut: false,
    logout: vi.fn(),
    profile: { id: 100, username: "alice", role: 1 },
}))
vi.mock("@/hooks/useMainStore", () => ({
    useMainStore: (selector: (s: typeof state) => unknown) => selector(state),
}))
vi.mock("@/hooks/useAuth", () => ({
    useAuth: () => ({ logout: state.logout, loggingOut: state.loggingOut }),
}))
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => state.desktop }))
vi.mock("@/components/mode-toggle", () => ({ ModeToggle: () => null }))
vi.mock("@/lib/i18n", () => ({ default: { t: (key: string) => key } }))
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
afterEach(() => {
    cleanup()
    state.logout.mockClear()
})

function openAccountMenu() {
    render(
        <MemoryRouter>
            <Header />
        </MemoryRouter>,
    )
    const accountMenu = document.querySelector<HTMLElement>('[aria-haspopup="menu"]')
    expect(accountMenu).not.toBeNull()
    fireEvent.keyDown(accountMenu!, { key: "Enter" })
}

test.each([true, false])("the logout item triggers logout (desktop=%s)", async (desktop) => {
    state.desktop = desktop
    state.loggingOut = false
    openAccountMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: /Logout/ }))
    expect(state.logout).toHaveBeenCalledTimes(1)
    // The menu stays open so the in-progress state and a retry remain visible.
    expect(screen.getByRole("menuitem", { name: /Logout/ })).toBeTruthy()
})

// While the revocation request is in flight the item shows progress and cannot
// be clicked again.
test.each([true, false])(
    "the logout item is disabled while logging out (desktop=%s)",
    async (desktop) => {
        state.desktop = desktop
        state.loggingOut = true
        openAccountMenu()
        const item = await screen.findByRole("menuitem", { name: /LoggingOut/ })
        expect(item.getAttribute("aria-disabled")).toBe("true")
        fireEvent.click(item)
        expect(state.logout).not.toHaveBeenCalled()
    },
)
