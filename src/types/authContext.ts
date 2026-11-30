import { ModelProfile } from "@/types"

export interface AuthContextProps {
    profile: ModelProfile | undefined
    loading: boolean
    login: (username: string, password: string) => void
    loginOauth2: () => void
    logout: () => void | Promise<void>
    /** True while a logout request is in flight. */
    loggingOut?: boolean
}
