/**
 * Thrown when the TestImprint API returns a non-2xx response or the request
 * couldn't be made at all (network error). Carries the HTTP status, the
 * parsed body if JSON, and the original Response when available.
 */
export class TestImprintError extends Error {
  status: number;
  body: unknown;
  response?: Response;

  constructor(status: number, message: string, body?: unknown, response?: Response) {
    super(message);
    this.status = status;
    this.body = body;
    this.response = response;
    this.name = "TestImprintError";
  }

  /**
   * Best-effort message extractor: prefers the API's `error` string, falls
   * back to HTTP status + statusText.
   */
  static fromResponse(response: Response, body: unknown): TestImprintError {
    const fallback = `HTTP ${response.status} ${response.statusText || ""}`.trim();
    const message =
      body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : fallback;
    return new TestImprintError(response.status, message, body, response);
  }
}
