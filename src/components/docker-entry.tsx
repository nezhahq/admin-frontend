import en from "@/locales/en/docker.json"
import zh from "@/locales/zh-CN/docker.json"
import i18n from "i18next"
import useSWR from "swr"

function register() {
    i18n.addResourceBundle("en-US", "translation", en, true, false)
    i18n.addResourceBundle("zh-CN", "translation", zh, true, false)
}
if (i18n.isInitialized) register()
else i18n.on("initialized", register)

// Subscribe to Root's existing settings cache. Never probe an old panel.
export function useDockerAvailability() {
    const { data, error } = useSWR<{ config?: { docker_visibility?: string } }>("/api/v1/setting", null)
    if (!data?.config?.docker_visibility) return false
    return error ? undefined : true
}

export function useDockerEnabled() {
    return useDockerAvailability() === true
}
