import WAFPage from "@/routes/waf"
import { ModelWAFApiMock } from "@/types"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
    swr: vi.fn(),
    refresh: vi.fn(),
    deleteBlockedAddresses: vi.fn(),
    translate: (key: string, options?: { range?: string }) =>
        options?.range ? `${key}:${options.range}` : key,
}))

vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: mocks.translate }),
    initReactI18next: { type: "3rdParty", init: () => undefined },
}))
vi.mock("sonner", () => ({ toast: vi.fn() }))
vi.mock("swr", () => ({ default: mocks.swr }))
vi.mock("@/api/waf", () => ({ deleteWAF: mocks.deleteBlockedAddresses }))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ profile: { role: 0 } }) }))

const blockedUntil = Date.UTC(2026, 11, 12, 10, 0, 0) / 1000

function serveBlockedAddresses(entries: Partial<ModelWAFApiMock>[]) {
    mocks.swr.mockReturnValue({
        data: {
            value: entries.map((entry) => ({ count: 1, block_identifier: -125, ...entry })),
            pagination: { offset: 0, limit: 10, total: entries.length },
        },
        mutate: mocks.refresh,
        isLoading: false,
    })
}

function rowOf(text: string) {
    // The IP column comes first; a range block column may show the same text.
    const row = screen.getAllByText(text)[0].closest("tr")
    if (!row) throw new Error(`row ${text} not found`)
    return row
}

beforeEach(() => {
    vi.resetAllMocks()
})

afterEach(() => {
    cleanup()
})

test("each entry shows the range blocking it and until when", () => {
    serveBlockedAddresses([
        {
            ip: "2001:db8:1:1::/64",
            blocked_range: "2001:db8:1::/48",
            blocked_until: blockedUntil,
        },
        { ip: "192.0.2.1", blocked_range: "192.0.2.1", blocked_until: blockedUntil },
        { ip: "192.0.2.2" },
    ])
    render(
        <MemoryRouter>
            <WAFPage />
        </MemoryRouter>,
    )

    const rangeRow = rowOf("2001:db8:1:1::/64")
    expect(within(rangeRow).getByText("2001:db8:1::/48")).not.toBeNull()
    expect(within(rangeRow).getByText("2026-12-12T10:00:00.000Z")).not.toBeNull()

    const addressRow = rowOf("192.0.2.1")
    expect(within(addressRow).getByText("2026-12-12T10:00:00.000Z")).not.toBeNull()
    // Blocked by its own failures: unblocking the row is enough.
    expect(within(addressRow).queryByText("UnblockRange")).toBeNull()

    const expiredRow = rowOf("192.0.2.2")
    expect(within(expiredRow).getByText("NotBlocked")).not.toBeNull()
    expect(within(expiredRow).getByText("-")).not.toBeNull()
})

// A range block also covers entries whose own failures are over. Deleting one
// row would leave it in place, so the range can be unblocked as a whole.
test("an administrator can unblock a whole range block from an entry it covers", async () => {
    serveBlockedAddresses([
        {
            ip: "2001:db8:1:1::/64",
            blocked_range: "2001:db8:1::/48",
            blocked_until: blockedUntil,
        },
    ])
    mocks.deleteBlockedAddresses.mockResolvedValue(undefined)
    render(
        <MemoryRouter>
            <WAFPage />
        </MemoryRouter>,
    )

    fireEvent.click(within(rowOf("2001:db8:1:1::/64")).getByText("UnblockRange"))
    const dialog = screen.getByRole("alertdialog")
    expect(within(dialog).getByText("UnblockRangeDescription:2001:db8:1::/48")).not.toBeNull()
    fireEvent.click(within(dialog).getByText("Confirm"))

    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1))
    expect(mocks.deleteBlockedAddresses).toHaveBeenCalledExactlyOnceWith(["2001:db8:1::/48"])
})
