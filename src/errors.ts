/**
 * Turn any rejection reason into a readable message.
 *
 * The Siebly SDKs reject with Error instances for network failures, but exchange
 * API errors can be plain response objects such as { code, msg } (OKX) or
 * { message: "OK", body: { msg } } (KuCoin). String(reason) would print
 * "[object Object]" for those, so pick the most specific text field instead.
 */
export function formatError(reason: unknown): string {
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === "string") return reason;
  if (typeof reason === "object" && reason !== null) {
    const text = pickMessage(reason);
    if (text) return text;
    try {
      const json = JSON.stringify(reason);
      if (json && json !== "{}") return json.length > 300 ? json.slice(0, 300) + "..." : json;
    } catch {
      // circular structure, fall through
    }
  }
  return String(reason);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value !== "OK" ? value.trim() : undefined;
}

function pickMessage(obj: object): string | undefined {
  const body = Reflect.get(obj, "body");
  if (typeof body === "object" && body !== null) {
    const inner = str(Reflect.get(body, "msg")) ?? str(Reflect.get(body, "message"));
    if (inner) return inner;
  }
  const response = Reflect.get(obj, "response");
  if (typeof response === "object" && response !== null) {
    const data = Reflect.get(response, "data");
    if (typeof data === "object" && data !== null) {
      const inner = str(Reflect.get(data, "msg")) ?? str(Reflect.get(data, "message"));
      if (inner) return inner;
    }
  }
  for (const key of ["msg", "retMsg", "err_msg", "message", "error"]) {
    const value = Reflect.get(obj, key);
    const text = str(value);
    if (text) return text;
    if (typeof value === "object" && value !== null) {
      const nested = str(Reflect.get(value, "message")) ?? str(Reflect.get(value, "msg"));
      if (nested) return nested;
    }
  }
  return undefined;
}
