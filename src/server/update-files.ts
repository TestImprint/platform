import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";

export const updateTag = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/);
export const updateDigest = z.string().regex(/^[0-9a-f]{64}$/);

export async function readUpdateFile(file: string, maxBytes: number): Promise<unknown> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error("Invalid update file.");
    return JSON.parse(await handle.readFile("utf8"));
  } finally { await handle.close(); }
}
