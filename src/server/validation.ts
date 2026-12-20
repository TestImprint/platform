import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

const jsonObjectSchema = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObjectSchema>;

export async function readJsonObject<T = JsonObject>(
  c: Context,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (cause) {
    throw new HTTPException(400, {
      message: "Request body must contain valid JSON.",
      cause,
    });
  }

  const parsed = jsonObjectSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HTTPException(400, {
      message: "Request body must be a JSON object.",
      cause: parsed.error,
    });
  }
  return parsed.data as T;
}

export async function readJsonWithSchema<TSchema extends z.ZodType>(
  c: Context,
  schema: TSchema,
): Promise<z.infer<TSchema>> {
  const body = await readJsonObject(c);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new HTTPException(400, {
      message: parsed.error.issues[0]?.message ?? "Request validation failed.",
      cause: parsed.error,
    });
  }
  return parsed.data;
}
