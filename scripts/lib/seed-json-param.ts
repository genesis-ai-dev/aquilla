/** Postgres `json` columns require valid JSON text — plain strings must be quoted. */
export function seedJsonParam(value: unknown): unknown {
    if (value == null) return null;
    if (typeof value === "object") return JSON.stringify(value);
    if (typeof value === "string") {
        try {
            JSON.parse(value);
            return value;
        } catch {
            return JSON.stringify(value);
        }
    }
    return JSON.stringify(value);
}