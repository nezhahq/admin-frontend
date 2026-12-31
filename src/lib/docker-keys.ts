function check(raw: unknown, keys: string[]): asserts raw is Record<string,unknown> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(k => !keys.includes(k)))
        throw new Error("Invalid inventory")
}

function page(raw: unknown) {
    check(raw, ["id","name","manage","can_edit","disabled_reason","monitoring_skipped","server_time","version","unchanged","polling","status","updated_at","containers"])
    if (typeof raw.status !== "string") throw new Error("Invalid inventory status")
    if (Array.isArray(raw.containers)) for (const row of raw.containers) {
        check(row, ["id","name","compose","image","state","health","started","created","network_mode","ports"])
        if (Array.isArray(row.ports)) for (const port of row.ports) check(port, ["IP","PublicPort","PrivatePort","Type"])
    }
}

export function inventory<T>(raw: T): T {
    if (raw && typeof raw === "object" && "nodes" in raw) {
        check(raw, ["nodes","disabled","next"])
        if (!Array.isArray(raw.nodes)) throw new Error("Invalid inventory")
        raw.nodes.forEach(page)
    } else page(raw)
    return raw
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
