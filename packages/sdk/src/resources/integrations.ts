import type { TestImprintClient } from "../client.js";
import type {
  Integration,
  IntegrationCreate,
  IntegrationDelivery,
} from "../types.js";

export class IntegrationsResource {
  constructor(private client: TestImprintClient) {}

  list(): Promise<Integration[]> {
    return this.client.request("GET", "/api/integrations");
  }

  /**
   * Create an integration. The HMAC `secret` is returned ONLY in this
   * response — store it immediately for webhook verification.
   */
  create(input: IntegrationCreate): Promise<Integration & { secret: string }> {
    return this.client.request("POST", "/api/integrations", { body: input });
  }

  update(
    id: string,
    patch: Partial<IntegrationCreate> & { enabled?: boolean },
  ): Promise<Integration> {
    return this.client.request("PATCH", `/api/integrations/${encodeURIComponent(id)}`, { body: patch });
  }

  delete(id: string): Promise<void> {
    return this.client.request("DELETE", `/api/integrations/${encodeURIComponent(id)}`);
  }

  /** Send a synthetic ping payload to verify the webhook configuration. */
  test(id: string): Promise<{ ok: boolean; statusCode: number | null; error: string | null; durationMs: number }> {
    return this.client.request("POST", `/api/integrations/${encodeURIComponent(id)}/test`);
  }

  listDeliveries(id: string, limit = 20): Promise<IntegrationDelivery[]> {
    return this.client.request(
      "GET",
      `/api/integrations/${encodeURIComponent(id)}/deliveries`,
      { query: { limit } },
    );
  }

  /** List the supported webhook event names. */
  events(): Promise<{ events: string[] }> {
    return this.client.request("GET", "/api/integrations/events");
  }
}
