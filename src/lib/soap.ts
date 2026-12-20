import type { ApiRequestDefinition } from "./runner/types";

export const soapEnvelopes = new Set([
  "http://schemas.xmlsoap.org/soap/envelope/",
  "http://www.w3.org/2003/05/soap-envelope",
]);

export function soapMediaType(value?: string): boolean {
  return !!value && /^\s*application\/soap\+xml\s*(?:;|$)/i.test(value);
}

export function isSoapRequest(api: ApiRequestDefinition): boolean {
  if (Object.entries(api.headers ?? {}).some(([key, value]) =>
    /^soapaction$/i.test(key) || (/^content-type$/i.test(key) && soapMediaType(value)))) return true;
  const body = api.body;
  return typeof body === "string" && body.trimStart().startsWith("<") && body.includes("Envelope") &&
    Array.from(soapEnvelopes).some(uri => body.includes(uri));
}

/** Keep data values inside the XML attribute or text node where the placeholder occurs. */
export function interpolateXmlBody(body: string, vars: Record<string, unknown>): string {
  let size = body.length;
  return body.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, key: string) => {
    if (!Object.hasOwn(vars, key) || vars[key] == null) return whole;
    // A value from an earlier substitution pass must remain literal data.
    const value = String(vars[key]).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;").replaceAll("'", "&apos;").replaceAll("{", "&#123;");
    size += value.length - whole.length;
    if (size > 1024 * 1024) throw new Error("API body must be text up to 1MB.");
    return value;
  });
}

export function isXmlBody(api: ApiRequestDefinition): boolean {
  return typeof api.body === "string" && api.body.trimStart().startsWith("<") && (isSoapRequest(api) ||
    Object.entries(api.headers ?? {}).some(([name, value]) =>
      /^content-type$/i.test(name) && /^\s*(?:text|application)\/(?:[\w.-]+\+)?xml\s*(?:;|$)/i.test(value)));
}
