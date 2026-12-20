import { updateServer } from "@/api/server"
import { ServerCard } from "@/components/server"
import { parsePublicNote } from "@/lib/public-note"
import type { ModelServer } from "@/types"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { toast } from "sonner"
import { afterEach, expect, test, vi } from "vitest"

vi.mock("@/api/server", () => ({ updateServer: vi.fn() }))
vi.mock("sonner", () => ({ toast: vi.fn() }))
afterEach(() => {
    cleanup()
    vi.clearAllMocks()
})

function edit(note: string) {
    const { container } = render(
        <ServerCard
            data={
                {
                    id: 7,
                    name: "edge",
                    display_index: 0,
                    public_note: note,
                    note: "",
                    enable_ddns: false,
                    hide_for_guest: false,
                } as ModelServer
            }
            mutate={vi.fn()}
        />,
    )
    fireEvent.click(container.querySelector("button")!)
    const dialog = screen.getByRole("dialog")
    return {
        name: dialog.querySelector("input[name=name]")!,
        raw: () => dialog.querySelector('textarea[rows="10"]') as HTMLTextAreaElement,
        mode: (name: string) => fireEvent.click(within(dialog).getByRole("button", { name })),
        submit: () => fireEvent.click(dialog.querySelector('button[type="submit"]')!),
    }
}

const legacy =
    ' { "billingDataMod": {"autoRenewal":0,"cycle":"月","custom":false},"theme":"dark" } '
test("editing only the server name preserves the original note byte for byte", async () => {
    const form = edit(legacy)
    fireEvent.change(form.name, { target: { value: "renamed" } })
    form.submit()
    await waitFor(() =>
        expect(updateServer).toHaveBeenCalledWith(
            7,
            expect.objectContaining({ name: "renamed", public_note: legacy }),
        ),
    )
})

test.each(["plain text", '{"billingDataMod":{"autoRenewal":2}}', "", "  raw  "])(
    "sends the current raw note %j",
    async (note) => {
        const form = edit(legacy)
        form.mode("Raw Text")
        fireEvent.change(form.raw(), { target: { value: note } })
        form.submit()
        await waitFor(() =>
            expect(updateServer).toHaveBeenCalledWith(
                7,
                expect.objectContaining({ public_note: note }),
            ),
        )
    },
)

test("structured edits preserve extensions and use legacy flags and billing cycles", async () => {
    expect(parsePublicNote(legacy)).toEqual({
        billingDataMod: { autoRenewal: "0", cycle: "Month", custom: false },
        theme: "dark",
    })
    const form = edit(legacy)
    fireEvent.click(screen.getAllByRole("switch")[0])
    form.mode("Raw Text")
    const current = JSON.parse(form.raw().value)
    expect(current).toEqual({
        billingDataMod: { autoRenewal: "1", cycle: "Month", custom: false },
        theme: "dark",
    })
    form.mode("Custom Fields")
    form.submit()
    await waitFor(() =>
        expect(updateServer).toHaveBeenCalledWith(
            7,
            expect.objectContaining({ public_note: JSON.stringify(current) }),
        ),
    )
})

test("invalid structured edits show an error and can still be corrected as raw text", async () => {
    const form = edit(legacy)
    form.mode("Raw Text")
    fireEvent.change(form.raw(), { target: { value: '{"billingDataMod":{"cycle":"invalid"}}' } })
    form.mode("Custom Fields")
    form.submit()
    await waitFor(() => expect(toast).toHaveBeenCalled())
    expect(updateServer).not.toHaveBeenCalled()
    form.mode("Raw Text")
    fireEvent.change(form.raw(), { target: { value: "plain" } })
    form.mode("Custom Fields")
    expect(form.raw().value).toBe("plain")
    form.submit()
    await waitFor(() =>
        expect(updateServer).toHaveBeenCalledWith(
            7,
            expect.objectContaining({ public_note: "plain" }),
        ),
    )
})
