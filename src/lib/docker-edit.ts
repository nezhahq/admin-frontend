import { isMap, isScalar, isSeq, parseDocument, stringify } from "yaml"

const fields = [
    "container_name",
    "image",
    "network_mode",
    "restart",
    "ports",
    "environment",
    "volumes",
] as const
export type Field = (typeof fields)[number]
export type Values = Record<Field, string[][]>
type Binding = { HostIp: string; HostPort: string }
type Ports = Record<string, Binding[]>

// Only literal Compose bind sources can be rebased. A bare name is a Docker volume.
export function mountMode(source: string) {
    if (source.includes("$") || source.includes("\\")) return
    if (source.startsWith("/")) return "absolute"
    if (/^\.\.?(\/|$)/.test(source)) return "relative"
}

// POSIX path components, relative to the directory used by compose --project-directory.
export function mountPath(base: string, source: string, relative: boolean) {
    const project = base.split("/").filter(Boolean)
    const target = source.startsWith("/") ? [] : [...project]
    for (const part of source.split("/")) {
        if (part === "..") target.pop()
        else if (part && part !== ".") target.push(part)
    }
    if (!relative) return "/" + target.join("/")
    let i = 0
    while (i < project.length && project[i] === target[i]) i++
    const prefix = i === project.length ? "./" : "../".repeat(project.length - i)
    return prefix + target.slice(i).join("/")
}

function unpack(key: Field, value: string): string[] | null {
    if (key === "ports") {
        const match = value.match(/^(?:(\[.+\]|[^:]+):)?(\d+):(\d+)(?:\/(tcp|udp))?$/)
        return match
            ? [match[1]?.replace(/^\[|\]$/g, "") ?? "", match[2], match[3], match[4] || "tcp"]
            : null
    }
    if (key === "environment") {
        const i = value.indexOf("=")
        return i < 1 || /[\r\n]/.test(value) ? null : [value.slice(0, i), value.slice(i + 1)]
    }
    const m = value.match(/^([^:]+):([^:]+)(?::(ro|rw))?$/)
    return m ? [m[1], m[2], m[3] || ""] : null
}

function pack(key: Field, [a, b, c, d]: string[]) {
    if (key === "environment") return a + "=" + b
    if (key === "volumes") return a + ":" + b + (c ? ":" + c : "")
    const host = a.includes(":") ? "[" + a + "]" : a
    return (a ? host + ":" : "") + b + ":" + c + (d === "udp" ? "/udp" : "")
}

// Edit the selected service in the source document, not the flattened output of compose config.
export function readDraft(text: string, service?: string) {
    const doc = service ? parseDocument(text, { intAsBigInt: true, logLevel: "silent" }) : undefined
    const node = doc?.getIn(["services", service])
    if (doc && (doc.errors.length || !isMap(node) || node.anchor || node.has("<<") || !node.range)) return
    const svc = isMap(node) ? node : undefined
    const spec = doc ? undefined : JSON.parse(text)
    if (!doc && (!spec || fields.some((k) => spec[k] === undefined))) return
    const values = {} as Values
    const locked = new Set<Field>()
    for (const k of fields) {
        const item = svc?.get(k, true)
        const scalar = !["ports", "environment", "volumes"].includes(k)
        values[k] = scalar ? [[""]] : []
        if (svc && !svc.has(k)) {
            if (k === "network_mode" && svc.has("networks")) locked.add(k)
            continue
        }
        if ((isScalar(item) || isMap(item) || isSeq(item)) && item.tag && item.tag !== "!override") {
            locked.add(k)
            continue
        }
        if (scalar) {
            const value = spec ? spec[k] : isScalar(item) && !item.anchor ? item.value : null
            if (typeof value === "string" && !/[\r\n]/.test(value)) values[k] = [[value]]
            else locked.add(k)
        } else if (spec && k === "ports") {
            for (const [target, pins] of Object.entries((spec.ports ?? {}) as Ports)) {
                const [port, proto] = target.split("/")
                for (const b of pins) values[k].push([b.HostIp, b.HostPort, port, proto])
            }
        } else if (k === "environment" && isMap(item) && !item.anchor) {
            for (const { key, value } of item.items) {
                if (
                    !isScalar(key) ||
                    key.tag || key.anchor ||
                    key.value === "<<" ||
                    !isScalar(value) ||
                    value.tag || value.anchor ||
                    value.value == null ||
                    /[\r\n]/.test(String(value.value))
                )
                    locked.add(k)
                else values[k].push([String(key.value), String(value.value)])
            }
        } else {
            const list = spec
                ? (spec[k] ?? [])
                : isSeq(item) && !item.anchor
                  ? item.items.map((v) => (isScalar(v) && !v.tag && !v.anchor ? v.value : null))
                  : null
            if (!Array.isArray(list)) locked.add(k)
            else
                for (const value of list) {
                    const row = typeof value === "string" && unpack(k, value)
                    if (!row) locked.add(k)
                    else values[k].push(row)
                }
        }
    }
    function changes(next: Values) {
        return fields.filter(k => !locked.has(k) && next[k] !== values[k] &&
            JSON.stringify(next[k]) !== JSON.stringify(values[k]))
    }
    // Always write from the initial document so reverting one field restores its original syntax.
    function write(next: Values, changed = changes(next)) {
        if (!changed.length) return text
        // Re-serializing the document can turn another service's octal 0440 into 440.
        // The parser's value ranges leave tags such as !override in the source.
        const edits: { start: number; end: number; value: string }[] = []
        const eol = text.includes("\r\n") ? "\r\n" : "\n"
        const run = spec && { ...spec }
        for (const k of changed) {
            const rows = next[k]
            if (run && k === "ports") {
                const bindings: Ports = Object.create(null)
                for (const [HostIp, HostPort, port, proto] of rows)
                    (bindings[port + "/" + proto] ??= []).push({ HostIp, HostPort })
                run.ports = bindings
                continue
            }
            let value: unknown = ["ports", "environment", "volumes"].includes(k)
                ? rows.map((r) => pack(k, r))
                : rows[0][0]
            if (run) {
                run[k] = value
                continue
            }
            if (!svc?.range) throw new Error("Use source editor")
            const old = svc.get(k, true)
            if (k === "environment" && isMap(old)) value = Object.fromEntries(rows)
            const literal = typeof value === "string" && !svc.flow
                ? stringify(value, { version: "1.1", lineWidth: 0 }).trimEnd()
                : JSON.stringify(value)
            let at = svc.range[0]
            let removeTo: number | undefined
            if (old) {
                if (!(isScalar(old) || isSeq(old) || isMap(old)) || !old.range) throw new Error("Use source editor")
                const [start, end, tail] = old.range
                if (value !== "") {
                    edits.push({ start, end, value: literal + (text[end - 1] === "\n" ? eol : "") })
                    continue
                }
                const key = svc.items.find(p => isScalar(p.key) && p.key.value === k)?.key
                if (!isScalar(key) || !key.range) throw new Error("Use source editor")
                at = key.range[0]
                removeTo = tail
            }
            // Inserting or removing a whole key requires a simple block mapping.
            const line = text.lastIndexOf("\n", at) + 1
            const indent = text.slice(line, at)
            if (svc.flow || !/^ +$/.test(indent)) throw new Error("Use source editor")
            edits.push({ start: line, end: removeTo ?? line, value: old ? "" : indent + k + ": " + literal + eol })
        }
        if (run) return JSON.stringify(run)
        let yaml = text
        for (const { start, end, value } of edits.sort((a,b) => b.start - a.start || b.end - a.end))
            yaml = yaml.slice(0, start) + value + yaml.slice(end)
        return yaml
    }
    return { values, locked, write, changes }
}
