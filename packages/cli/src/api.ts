import type { CliConfig } from "./config.js";

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = "ApiError";
  }
}

export type ApiClient = {
  apiUrl: string;
  request: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  raw: (path: string, init?: RequestInit) => Promise<Response>;
};

export function createApiClient(config: CliConfig, requireKey = true): ApiClient {
  if (requireKey && !config.apiKey) {
    throw new ApiError(
      0,
      "No API key configured. Run `testimprint login` or set TESTIMPRINT_API_KEY.",
    );
  }

  const apiUrl = config.apiUrl.replace(/\/+$/, "");

  async function raw(path: string, init: RequestInit = {}): Promise<Response> {
    const url = path.startsWith("http") ? path : `${apiUrl}${path}`;
    const headers = new Headers(init.headers);
    if (config.apiKey) headers.set("Authorization", `Bearer ${config.apiKey}`);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return fetch(url, { ...init, headers });
  }

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await raw(path, init);
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        try {
          body = await res.text();
        } catch {
          /* ignore */
        }
      }
      const message =
        (body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string"
          ? (body as { error: string }).error
          : null) || `HTTP ${res.status}`;
      throw new ApiError(res.status, message, body);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  return { apiUrl, request, raw };
}
