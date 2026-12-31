import { invalidateDockerViews } from "@/lib/docker-keys"
import { useSWRConfig } from "swr"
import { revokeServerSession } from "@/api/api"
import { getProfile, login as loginRequest } from "@/api/user"
import { clearMCPOAuthReturn, consumeMCPOAuthReturn } from "@/lib/mcp-oauth-navigation"
import { AuthContextProps } from "@/types"
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { useMainStore } from "./useMainStore"

const AuthContext = createContext<AuthContextProps>({
    profile: undefined,
    loading: true,
    login: () => {},
    loginOauth2: () => {},
    logout: () => {},
})

// Admin is role 0 on the backend. A missing/non-numeric role must never
// collapse to 0, or a malformed profile response would be treated as admin
// client-side; default unknown roles to a non-admin value instead.
const NON_ADMIN_ROLE = 1
function normalizeRole(role: unknown): number {
    return typeof role === "number" && Number.isFinite(role) ? role : NON_ADMIN_ROLE
}

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const profile = useMainStore((store) => store.profile)
    const setProfile = useMainStore((store) => store.setProfile)
    const [loading, setLoading] = useState(true)
    const { t } = useTranslation()

    // An explicit login/logout (or its getProfile) resolving while the initial
    // mount probe is still in flight must win: bump this so the stale probe's
    // result is discarded instead of clobbering the authenticated state.
    const authEpoch = useRef(0)

    useEffect(() => {
        const epoch = authEpoch.current
        ;(async () => {
            try {
                const user = await getProfile()
                if (authEpoch.current !== epoch) return
                user.role = normalizeRole(user.role)
                setProfile(user)
            } catch {
                if (authEpoch.current !== epoch) return
                setProfile(undefined)
            } finally {
                setLoading(false)
            }
        })()
    }, [setProfile])

    const navigate = useNavigate()
    const { mutate } = useSWRConfig()
    const sessionChanged = useCallback(() => {
        invalidateDockerViews()
        // Root remains mounted during SPA login. Revalidate with the new cookie.
        void mutate("/api/v1/setting", undefined, { revalidate: true })
    }, [mutate])

    const login = useCallback(
        async (username: string, password: string) => {
            try {
                await loginRequest(username, password)
                const user = await getProfile()
                sessionChanged()
                authEpoch.current++
                user.role = normalizeRole(user.role)
                setProfile(user)
                navigate(consumeMCPOAuthReturn())
            } catch (error: any) {
                const msg = error?.message
                if (msg === "ApiErrorUnauthorized" || msg === "Unauthorized") {
                    toast(t("InvalidUsernameOrPassword"))
                } else {
                    toast(msg || t("NetworkError"))
                }
            } finally {
                // An explicit login resolves auth regardless of the still-pending
                // mount probe; clear loading so ProtectedRoute stops blanking.
                setLoading(false)
            }
        },
        [navigate, setProfile, t, sessionChanged],
    )

    const loginOauth2 = useCallback(async () => {
        try {
            const user = await getProfile()
            sessionChanged()
            authEpoch.current++
            user.role = normalizeRole(user.role)
            setProfile(user)
            // Remove the provider callback flag before navigation, otherwise
            // cleanup would strip the new MCP authorization query parameters.
            window.history.replaceState({}, document.title, window.location.pathname)
            navigate(consumeMCPOAuthReturn())
        } catch (error: any) {
            toast(error.message)
        } finally {
            setLoading(false)
        }
    }, [navigate, setProfile, sessionChanged])

    // 吊销请求在后端慢的时候要等几秒，用户可能会再点一次登出。
    // 进行中的登出只做一遍：重复点击拿到的是同一个 promise，不会重复发请求；
    // loggingOut 让界面在这段时间禁用登出入口并显示“正在退出”。
    const logoutInProgress = useRef<Promise<void> | null>(null)
    const [loggingOut, setLoggingOut] = useState(false)

    const performLogout = useCallback(async () => {
        const revoked = await revokeServerSession()
        if (!revoked) {
            // nz-jwt 可能是 HttpOnly，前端清不掉它：吊销失败时如果照常跳到登录页，
            // 有效会话会留在浏览器里，刷新后又恢复登录。所以保留全部登录状态，
            // 让用户重试。
            toast.error(t("LogoutFailed"))
            return
        }
        clearMCPOAuthReturn()
        authEpoch.current++
        // Non-HttpOnly cookies of older dashboards are still cleared here.
        document.cookie.split(";").forEach(function (c) {
            document.cookie = c
                .replace(/^ +/, "")
                .replace(/=.*/, "=;expires=" + new Date().toUTCString() + ";path=/")
        })
        setProfile(undefined)
        sessionChanged()
        setLoading(false)
        navigate("/dashboard/login", { replace: true })
    }, [navigate, setProfile, t, sessionChanged])

    const logout = useCallback(() => {
        if (!logoutInProgress.current) {
            setLoggingOut(true)
            logoutInProgress.current = performLogout().finally(() => {
                logoutInProgress.current = null
                setLoggingOut(false)
            })
        }
        return logoutInProgress.current
    }, [performLogout])

    const value = useMemo(
        () => ({
            profile,
            loading,
            login,
            loginOauth2,
            logout,
            loggingOut,
        }),
        [profile, loading, login, loginOauth2, logout, loggingOut],
    )
    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export const useAuth = () => {
    return useContext(AuthContext)
}
