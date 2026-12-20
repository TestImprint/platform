import type { TestImprintClient } from "../client.js";
import type { Environment, EnvironmentVariable, EnvironmentCreate } from "../types.js";

export class EnvironmentsResource {
  constructor(private client: TestImprintClient) {}

  list(): Promise<Environment[]> {
    return this.client.request("GET", "/api/environments");
  }

  create(input: EnvironmentCreate): Promise<Environment> {
    return this.client.request("POST", "/api/environments", { body: input });
  }

  update(id: string, patch: { label?: string; baseUrl?: string; isDefault?: boolean }): Promise<Environment> {
    return this.client.request("PATCH", `/api/environments/${encodeURIComponent(id)}`, { body: patch });
  }

  delete(id: string): Promise<void> {
    return this.client.request("DELETE", `/api/environments/${encodeURIComponent(id)}`);
  }

  /** Resolve an environment by its `name` slug. Throws if not found. */
  async findByName(name: string): Promise<Environment> {
    const list = await this.list();
    const match = list.find((e) => e.name === name);
    if (!match) throw new Error(`Environment "${name}" not found in this workspace`);
    return match;
  }

  listVariables(envId: string): Promise<EnvironmentVariable[]> {
    return this.client.request("GET", `/api/environments/${encodeURIComponent(envId)}/variables`);
  }

  createVariable(envId: string, input: { key: string; value: string; isSecret?: boolean }): Promise<EnvironmentVariable> {
    return this.client.request("POST", `/api/environments/${encodeURIComponent(envId)}/variables`, { body: input });
  }

  updateVariable(envId: string, varId: string, patch: { value?: string; isSecret?: boolean }): Promise<EnvironmentVariable> {
    return this.client.request(
      "PATCH",
      `/api/environments/${encodeURIComponent(envId)}/variables/${encodeURIComponent(varId)}`,
      { body: patch },
    );
  }

  deleteVariable(envId: string, varId: string): Promise<void> {
    return this.client.request(
      "DELETE",
      `/api/environments/${encodeURIComponent(envId)}/variables/${encodeURIComponent(varId)}`,
    );
  }

  /**
   * Reveal a secret variable's plaintext value. Owner-only — throws 403 if
   * the API key was not minted by an owner of the workspace.
   */
  revealVariable(envId: string, varId: string): Promise<{ key: string; value: string }> {
    return this.client.request(
      "POST",
      `/api/environments/${encodeURIComponent(envId)}/variables/${encodeURIComponent(varId)}/reveal`,
    );
  }
}
