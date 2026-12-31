// Only the compact inventory endpoint is consumed.
const fields = { i:"id", n:"name", m:"manage", t:"server_time", v:"version", u:"unchanged", p:"polling", q:"status", a:"updated_at", c:"containers" }
const container = { i:"id", n:"name", o:"compose", g:"image", s:"state", h:"health", t:"started", c:"created", m:"network_mode", p:"ports" }
const port = { a:"IP", u:"PublicPort", d:"PrivatePort", y:"Type" }

function expand(raw: unknown, keys: Record<string, string>) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid inventory")
    const out: Record<string, unknown> = {}
    for (const [k,v] of Object.entries(raw)) {
        if (!Object.prototype.hasOwnProperty.call(keys, k)) throw new Error("Invalid inventory key")
        out[keys[k]] = v
    }
    return out
}

function page(raw: unknown) {
    const obj = expand(raw, fields)
    if (typeof obj.status !== "string") throw new Error("Invalid inventory status")
    if (Array.isArray(obj.containers)) obj.containers = obj.containers.map(x => {
        const row = expand(x, container)
        if (Array.isArray(row.ports)) row.ports = row.ports.map(p => expand(p, port))
        return row
    })
    return obj
}

export function inventory<T>(raw: T): T {
    if (!raw || typeof raw !== "object" || !("z" in raw)) return page(raw) as T
    const result = expand(raw, { z:"nodes", d:"disabled", x:"next" })
    if (Array.isArray(result.nodes)) result.nodes = result.nodes.map(page)
    return result as T
}

export function invalidateDockerViews(){
 if(typeof BroadcastChannel==="undefined")return
 const channel=new BroadcastChannel("nezha-docker-scope")
 channel.postMessage("invalidate")
 channel.close()
}
export function watchDockerViews(clear:()=>void,refresh:()=>void){
 const channel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("nezha-docker-scope"):null
 const restore=(event:PageTransitionEvent)=>{ if(event.persisted)refresh() }
 if(channel)channel.onmessage=()=>{ clear(); if(!document.hidden)refresh() }
 window.addEventListener("pagehide",clear)
 window.addEventListener("pageshow",restore)
 return ()=>{
 channel?.close()
 window.removeEventListener("pagehide",clear)
 window.removeEventListener("pageshow",restore)
 }
}
