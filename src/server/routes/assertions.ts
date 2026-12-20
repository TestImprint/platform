// src/server/routes/assertions.ts
import { Hono } from "hono";
import { requireAuth, type AppEnv } from "../middleware";
import { requireWorkspacePermission } from "../authorization";
import { suggestAssertions } from "../../lib/assertions/suggest";
import { ProposedAssertionSchema, SuggestRequestSchema } from "../../lib/assertions/types";
import { z } from "zod";
import { resolveAI, workspaceAI } from "../ai/config";
import { requestStructured } from "../ai/provider";

export const assertionRoutes = new Hono<AppEnv>();

assertionRoutes.post("/suggest-assertions", requireAuth, requireWorkspacePermission("flows:write"), async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON" }, 400);
  }

  const parsed = SuggestRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
  }

  if (parsed.data.steps.length === 0) {
    return c.json({ assertions: [], droppedMalformed: 0 });
  }

  try {
    const workspaceId = c.get("workspaceId");
    // Preserve operator-configured local inference for workspaces inheriting the server.
    const config = process.env.LLM_PROVIDER?.toLowerCase() === "local"
      ? await workspaceAI(workspaceId)
      : await resolveAI(workspaceId, "claude-haiku-4-5");
    const result = await suggestAssertions(parsed.data, config ? {
      client: {
        async proposeAssertions({ systemPrompt, userMessage }) {
          const response = await requestStructured(config, {
            system: systemPrompt.replace("Return via the propose_assertions tool.", "Return JSON."),
            messages: [{ role: "user", content: userMessage }],
            schema: z.object({ assertions: z.array(ProposedAssertionSchema.required()) }),
            schemaName: "ProposedAssertions", maxTokens: 3000,
          });
          return response.parsed_output;
        },
      },
    } : {});
    if (result.droppedMalformed > 0) {
      console.warn(
        `[assertions] dropped ${result.droppedMalformed} malformed items for workspace ${c.get("workspaceId")}`
      );
    }
    return c.json(result);
  } catch {
    console.error("[assertions] suggestion failed");
    return c.json({ error: "suggestion failed" }, 502);
  }
});
