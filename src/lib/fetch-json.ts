export async function fetchJson<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = res.status === 204 ? "" : await res.text();
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`.trim();
    if (text) {
      try {
        const body = JSON.parse(text) as { error?: unknown };
        if (typeof body.error === "string") message = body.error;
      } catch {
        // Keep the status-based fallback for non-JSON error responses.
      }
    }
    throw new Error(message);
  }
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}
