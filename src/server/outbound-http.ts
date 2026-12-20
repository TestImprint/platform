import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_RESPONSE_LIMIT = 500;
const MAX_REDIRECTS = 3;

export type OutboundResponse = {
  ok: boolean;
  status: number;
  body: string;
  url: string;
};

function isBlockedIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet))) {
    return true;
  }
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isBlockedIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0];
  const mappedIpv4 = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mappedIpv4) return isBlockedIpv4(mappedIpv4);

  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith("ff") ||
    normalized.startsWith("2001:db8:")
  );
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !isBlockedIpv4(address);
  if (family === 6) return !isBlockedIpv6(address);
  return false;
}

function privateTargetsAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_WEBHOOKS === "1";
}

function parseOutboundUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Webhook URL must be a valid absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Webhook URL must use http or https");
  }
  if (url.username || url.password) {
    throw new Error("Webhook URL must not contain credentials");
  }
  return url;
}

async function resolveTarget(url: URL): Promise<{ address: string; family: 4 | 6 }> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(hostname);
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily as 4 | 6 }]
    : await lookup(hostname, { all: true, verbatim: true });

  if (addresses.length === 0) throw new Error("Webhook host did not resolve");
  if (!privateTargetsAllowed() && addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("Webhook URL resolves to a private or reserved network address");
  }

  return addresses[0] as { address: string; family: 4 | 6 };
}

export async function validateOutboundUrl(value: string): Promise<void> {
  await resolveTarget(parseOutboundUrl(value));
}

export async function postJsonSafely(
  value: string,
  body: string,
  options: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    responseLimit?: number;
  } = {},
): Promise<OutboundResponse> {
  return requestWithRedirects(value, "POST", body, options, 0);
}

export async function getSafely(
  value: string,
  options: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    responseLimit?: number;
  } = {},
): Promise<OutboundResponse> {
  return requestWithRedirects(value, "GET", undefined, options, 0);
}

async function requestWithRedirects(
  value: string,
  method: "GET" | "POST",
  body: string | undefined,
  options: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    responseLimit?: number;
  },
  redirectCount: number,
): Promise<OutboundResponse> {
  const url = parseOutboundUrl(value);
  const { address, family } = await resolveTarget(url);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const responseLimit = options.responseLimit ?? DEFAULT_RESPONSE_LIMIT;

  const response = await new Promise<OutboundResponse & { location?: string }>(
    (resolve, reject) => {
      const transport = url.protocol === "https:" ? https : http;
      let settled = false;
      const finish = (result: OutboundResponse & { location?: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const request = transport.request(
        {
          protocol: url.protocol,
          hostname: address,
          family,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          method,
          servername: url.protocol === "https:" ? url.hostname : undefined,
          headers: {
            Host: url.host,
            ...(body === undefined
              ? {}
              : {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(body).toString(),
                }),
            ...options.headers,
          },
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          let bytes = 0;
          const complete = () => {
            const responseBody = Buffer.concat(chunks).toString("utf8");
            finish({
              ok: Boolean(incoming.statusCode && incoming.statusCode >= 200 && incoming.statusCode < 300),
              status: incoming.statusCode ?? 0,
              body: responseBody,
              url: url.toString(),
              location: incoming.headers.location,
            });
          };
          incoming.on("data", (chunk: Buffer) => {
            if (bytes >= responseLimit) return;
            const remaining = responseLimit - bytes;
            chunks.push(chunk.subarray(0, remaining));
            bytes += Math.min(chunk.length, remaining);
            if (bytes >= responseLimit) {
              complete();
              incoming.destroy();
            }
          });
          incoming.on("end", complete);
          incoming.on("error", (error) => {
            if (!settled) reject(error);
          });
        },
      );
      request.setTimeout(timeoutMs, () => {
        request.destroy(new Error(`Webhook request timed out after ${timeoutMs}ms`));
      });
      request.on("error", (error) => {
        if (!settled) reject(error);
      });
      request.end(body);
    },
  );

  if (
    response.location &&
    [301, 302, 303, 307, 308].includes(response.status)
  ) {
    if (redirectCount >= MAX_REDIRECTS) {
      throw new Error(`Webhook redirected more than ${MAX_REDIRECTS} times`);
    }
    const redirectedUrl = new URL(response.location, url).toString();
    if (new URL(redirectedUrl).origin !== url.origin) {
      throw new Error("Cross-origin webhook redirects are not allowed");
    }
    return requestWithRedirects(
      redirectedUrl,
      method,
      body,
      options,
      redirectCount + 1,
    );
  }

  return response;
}
