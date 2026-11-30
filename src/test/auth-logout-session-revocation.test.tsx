import { act, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

let profileStore: { id: number; role: number } | undefined
const setProfile = vi.fn((profile: typeof profileStore) => {
    profileStore = profile
})
vi.mock("@/hooks/useMainStore", () => ({
    useMainStore: (selector: any) => selector({ profile: profileStore, setProfile }),
}))
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const toastError = vi.fn()
vi.mock("sonner", () => ({
    toast: Object.assign(() => {}, { error: (msg: string) => toastError(msg) }),
}))
const navigate = vi.fn()
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }))
vi.mock("@/api/user", () => ({
    getProfile: vi.fn(async () => ({ id: 42, role: 0 })),
    login: vi.fn(async () => {}),
}))

const realFetch = globalThis.fetch

function expireCookie(name: string) {
    document.cookie = name + "=;expires=" + new Date(0).toUTCString() + ";path=/"
}

beforeEach(() => {
    profileStore = { id: 42, role: 0 }
    document.cookie = "nz-jwt=session-token;path=/"
    document.cookie = "nz-csrf=csrf-token;path=/"
})

afterEach(() => {
    globalThis.fetch = realFetch
    expireCookie("nz-jwt")
    expireCookie("nz-csrf")
    document.body.innerHTML = ""
    vi.clearAllMocks()
})

async function renderAndLogout() {
    const { AuthProvider, useAuth } = await import("@/hooks/useAuth")
    const captured: { auth?: ReturnType<typeof useAuth> } = {}
    function Capture() {
        captured.auth = useAuth()
        return null
    }
    await act(async () => {
        render(
            <AuthProvider>
                <Capture />
            </AuthProvider>,
        )
    })
    await act(async () => {
        await captured.auth!.logout()
    })
    return captured
}

// Deleting cookies in the browser ends nothing on the server. The session has
// to be revoked there, and the request must leave while the cookies that
// authenticate it (and the CSRF token it needs) still exist.
test("logout revokes the session on the server before clearing the cookies", async () => {
    const seen: { url: string; init?: RequestInit; cookiesAtRequest: string }[] = []
    globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
        seen.push({ url: String(input), init, cookiesAtRequest: document.cookie })
        return new Response(JSON.stringify({ success: true }), { status: 200 })
    }) as unknown as typeof fetch

    await renderAndLogout()

    const logoutRequests = seen.filter((request) => request.url.endsWith("/api/v1/logout"))
    expect(logoutRequests).toHaveLength(1)
    expect(logoutRequests[0].init?.method).toBe("POST")
    const sentHeaders = (logoutRequests[0].init?.headers ?? {}) as Record<string, string>
    expect(sentHeaders["X-CSRF-Token"]).toBe("csrf-token")
    // Redirects must not be followed: the target page's 200 is not a revocation.
    expect(logoutRequests[0].init?.redirect).toBe("manual")
    expect(logoutRequests[0].cookiesAtRequest).toContain("nz-jwt=session-token")

    expect(document.cookie).not.toContain("nz-jwt")
    expect(profileStore).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
})

// The dashboard answers every API call with HTTP 200 and reports the outcome
// in the body: { success: true } once revoked, and ApiErrorUnauthorized when
// the session is already invalid. Dashboards released before the logout
// endpoint existed answer 404. In all of these there is nothing left to
// revoke, so logging out must still work exactly as it used to.
test.each([
    ["the server revokes the session", 200, JSON.stringify({ success: true })],
    [
        "the session is already invalid",
        200,
        JSON.stringify({ success: false, error: "ApiErrorUnauthorized" }),
    ],
    ["the endpoint does not exist (404)", 404, "404 page not found"],
])("logout still clears the local session when %s", async (_name, status, body) => {
    globalThis.fetch = vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch

    await renderAndLogout()

    expect(document.cookie).not.toContain("nz-jwt")
    expect(profileStore).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
    expect(toastError).not.toHaveBeenCalled()
})

// With an HttpOnly nz-jwt the browser cannot delete the session cookie, so a
// failed revocation must not pretend the user is logged out: the session would
// survive and come back on the next reload. Stay on the page, keep every bit of
// login state, and ask the user to retry.
test.each([
    // The dashboard reports a failed revocation (for example a database error)
    // as HTTP 200 with success: false; the session is still alive.
    [
        "the server reports a failed revocation",
        async () =>
            new Response(JSON.stringify({ success: false, error: "database is locked" }), {
                status: 200,
            }),
    ],
    // A proxy or captive page answering 200 with HTML revoked nothing.
    [
        "a 200 response is not the dashboard's JSON",
        async () => new Response("<html>login</html>", { status: 200 }),
    ],
    // A proxy's basic-auth 401 says nothing about the dashboard session.
    ["a proxy answers 401", async () => new Response("unauthorized", { status: 401 })],
    ["the server fails (500)", async () => new Response("boom", { status: 500 })],
    ["the gateway fails (502)", async () => new Response("bad gateway", { status: 502 })],
    ["the server refuses (403)", async () => new Response("forbidden", { status: 403 })],
    [
        "the request fails",
        async () => {
            throw new TypeError("network down")
        },
    ],
    // With redirect: "manual" the browser hands back an opaque redirect
    // (type "opaqueredirect", status 0) instead of following it.
    [
        "the server redirects (opaque redirect)",
        async () =>
            ({
                type: "opaqueredirect",
                status: 0,
                ok: false,
                redirected: false,
            }) as Response,
    ],
    // A redirect that was followed anyway must not count as revocation, even
    // when the page it lands on answers 200.
    [
        "the request was redirected to a page that answers 200",
        async () =>
            ({
                type: "basic",
                status: 200,
                ok: true,
                redirected: true,
            }) as Response,
    ],
    [
        "the request times out",
        async () => {
            throw new DOMException("The operation timed out.", "TimeoutError")
        },
    ],
])("logout keeps the session and asks to retry when %s", async (_name, respond) => {
    globalThis.fetch = vi.fn(respond) as unknown as typeof fetch

    const captured = await renderAndLogout()

    expect(toastError).toHaveBeenCalledWith("LogoutFailed")
    expect(document.cookie).toContain("nz-jwt=session-token")
    expect(document.cookie).toContain("nz-csrf=csrf-token")
    expect(profileStore).toEqual({ id: 42, role: 0 })
    expect(setProfile).not.toHaveBeenCalledWith(undefined)
    expect(navigate).not.toHaveBeenCalled()
    expect(captured.auth!.loggingOut).toBe(false)
})

// After a failed attempt the user retries; once the server confirms, logout
// completes normally.
test("logout can be retried after a failure", async () => {
    const fetchMock = vi
        .fn()
        .mockImplementationOnce(async () => new Response("boom", { status: 503 }))
        .mockImplementation(
            async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
        )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const captured = await renderAndLogout()
    expect(navigate).not.toHaveBeenCalled()

    await act(async () => {
        await captured.auth!.logout()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(profileStore).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
})

// The revocation request can take seconds on a slow backend, and nothing on
// screen changes until it returns. Clicking "log out" again in that time must
// not send the request again.
test("clicking logout again while it is in progress does not repeat the request", async () => {
    let answerLogout: (response: Response) => void = () => {}
    const logoutAnswered = new Promise<Response>((resolve) => {
        answerLogout = resolve
    })
    const fetchMock = vi.fn(async () => logoutAnswered)
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const { AuthProvider, useAuth } = await import("@/hooks/useAuth")
    const captured: { auth?: ReturnType<typeof useAuth> } = {}
    function Capture() {
        captured.auth = useAuth()
        return null
    }
    await act(async () => {
        render(
            <AuthProvider>
                <Capture />
            </AuthProvider>,
        )
    })
    fetchMock.mockClear()

    let firstClick: Promise<void> = Promise.resolve()
    let secondClick: Promise<void> = Promise.resolve()
    await act(async () => {
        firstClick = Promise.resolve(captured.auth!.logout())
        secondClick = Promise.resolve(captured.auth!.logout())
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(captured.auth!.loggingOut).toBe(true)

    await act(async () => {
        answerLogout(new Response(JSON.stringify({ success: true }), { status: 200 }))
        await Promise.all([firstClick, secondClick])
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(profileStore).toBeUndefined()
    expect(captured.auth!.loggingOut).toBe(false)
})
