import type { TestImprintClient } from "../client.js";
import type { ActiveWorkspace, ApiKey } from "../types.js";

export class AuthResource {
  constructor(private client: TestImprintClient) {}

  /**
   * Resolve the user + active workspace for the configured credentials.
   * Works with either cookie sessions or Bearer API keys.
   */
  whoami(): Promise<{
    user: { id: string; email: string; name: string | null };
    workspace: ActiveWorkspace;
    scopes: string[];
  }> {
    return this.client.request("GET", "/api/auth/whoami");
  }

  listApiKeys(): Promise<ApiKey[]> {
    return this.client.request("GET", "/api/auth/api-keys");
  }

  /**
   * Generate a new API key with an owner session. The plaintext token is in `token` and is only
   * returned on this call — store it before the response goes out of scope.
   */
  createApiKey(name: string, scopes: string[] = ["*"]): Promise<ApiKey & { token: string }> {
    return this.client.request("POST", "/api/auth/api-keys", { body: { name, scopes } });
  }

  /** Requires an owner session. */
  revokeApiKey(id: string): Promise<void> {
    return this.client.request("DELETE", `/api/auth/api-keys/${encodeURIComponent(id)}`);
  }
}
