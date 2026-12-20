/**
 * @testimprint/sdk — Official TypeScript SDK for the TestImprint REST API.
 *
 * Quickstart:
 * ```ts
 * import { TestImprintClient } from "@testimprint/sdk";
 *
 * const client = new TestImprintClient({ apiKey: process.env.TESTIMPRINT_API_KEY });
 * const me = await client.auth.whoami();
 * const flows = await client.flows.list();
 * ```
 *
 * Webhook verification lives in a sub-export:
 * ```ts
 * import { parseWebhookEvent } from "@testimprint/sdk/webhooks";
 * ```
 */

export { TestImprintClient, createClient, type TestImprintClientOptions } from "./client.js";
export { TestImprintError } from "./error.js";
export * from "./types.js";
