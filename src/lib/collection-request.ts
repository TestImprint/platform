import type { ApiRequestDefinition } from "./runner/types";

export type Pair = { name: string; value: string };
export type CollectionRequest = {
  name: string;
  folder: string;
  method: string;
  url: string;
  headers: Pair[];
  params: Pair[];
  body?: string;
  warnings: string[];
  afterResponse?: string;
};

const sensitive =
  /password|passwd|secret|token|authorization|cookie|api[-_]?key|credential|signature|session|jwt|csrf|(?:^|[-_])(key|sig|auth|pwd)$/i;
const restricted =
  /^(host|connection|proxy-connection|trailer|upgrade|transfer-encoding|content-length|accept-encoding|expect|__proto__|constructor|prototype)$/i;
const supported = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);
const placeholder = /^\{\{[\w.-]+\}\}$/;
const manual = "Review placeholder values in the editor before running.";
const removed =
  "Credentials or reserved headers were omitted. Configure authentication with environment variables.";
const protectedField =
  "Sensitive fields use placeholders. Set values in the target environment.";
type Warn = (message: string) => void;

export function normalizeVariables(value: string) {
  return value.replace(/\{\{\s*(?:_\.)?([\w.-]+)\s*\}\}/g, "{{$1}}");
}
function encode(value: string) {
  return encodeURIComponent(normalizeVariables(value)).replace(
    /%7B%7B([\w.-]+)%7D%7D/gi,
    "{{$1}}",
  );
}
export function encodePair({ name, value }: Pair) {
  return encode(name) + "=" + encode(value);
}
function decoded(value: string) {
  try {
    return decodeURIComponent(value.replaceAll("+", " "));
  } catch {
    return value;
  }
}
function redact(key: string, value: unknown, warn: Warn) {
  if (typeof value === "string" && placeholder.test(value)) return value;
  warn(protectedField);
  const name = key
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/\W+/g, "_")
    .toUpperCase()
    .slice(0, 64);
  return "{{" + name + "}}";
}
function cleanPairs(text: string, warn: Warn) {
  return text
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq < 0) return pair;
      const key = decoded(pair.slice(0, eq));
      return sensitive.test(key)
        ? pair.slice(0, eq + 1) +
            redact(key, normalizeVariables(decoded(pair.slice(eq + 1))), warn)
        : pair;
    })
    .join("&");
}
function cleanBody(raw: string, contentType: string, warn: Warn) {
  const body = normalizeVariables(raw);
  if (/x-www-form-urlencoded/i.test(contentType)) return cleanPairs(body, warn);
  if (/^\s*[{[]/.test(body)) {
    let changed = false;
    try {
      const obj = JSON.parse(body, (key, value) => {
        if (!sensitive.test(key)) return value;
        const safe = redact(key, value, warn);
        changed ||= safe !== value;
        return safe;
      });
      return changed ? JSON.stringify(obj) : body;
    } catch {
      // Raw templates can be invalid JSON until variables are filled.
      if (sensitive.test(body)) {
        warn(
          "A body with possible credentials could not be parsed and was omitted.",
        );
        return undefined;
      }
    }
  }
  if (body.trim())
    warn("Review raw body text for secrets before adding this request.");
  return body;
}

/** Accept a single, complete assertion, optionally inside one named test.
 * Never evaluate scripts or infer assertions from snippets, comments or examples. */
function literalStatus(source: string) {
  if (source.length > 4096) return;
  const text = source.trim();
  const wrapper =
    /^(pm|insomnia)\.test\(\s*(?:"[^"\\\r\n]*"|'[^'\\\r\n]*')\s*,\s*(?:function\s*\(\s*\)|\(\s*\)\s*=>)\s*\{([^{}]+)\}\s*\);?$/.exec(
      text,
    );
  const assertion = (wrapper?.[2] ?? text).trim();
  const code = /^pm\.response\.to\.have\.status\(\s*([1-5]\d\d)\s*\);?$/.exec(
    assertion,
  );
  if (code && (!wrapper || wrapper[1] === "pm")) return Number(code[1]);
  const expect =
    /^(pm|insomnia)\.expect\(\s*\1\.response\.code\s*\)\.to\.eq(?:l|ual)?\(\s*([1-5]\d\d)\s*\);?$/.exec(
      assertion,
    );
  if (expect && (!wrapper || wrapper[1] === expect[1]))
    return Number(expect[2]);
}

/** The supplied base must be an explicit HTTP(S) destination, without query or credentials. */
export function collectionBase(value: string) {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (
      /^https?:$/.test(url.protocol) &&
      !url.username &&
      !url.password &&
      !/[?#\\\s]/.test(value)
    )
      return url.href.replace(/\/$/, "");
  } catch {
    /* Do not repeat the user's input in an error. */
  }
  throw new Error(
    "Use an HTTP or HTTPS base URL without credentials, query parameters or a fragment.",
  );
}

function requestUrl(req: CollectionRequest, base: string, warn: Warn) {
  const raw = normalizeVariables(req.url.trim()).split("#", 1)[0];
  if (
    !raw ||
    /[\r\n\\]/.test(raw) ||
    raw.startsWith("//") ||
    /^(?!https?:)[a-z][\w+.-]*:/i.test(raw)
  )
    return;
  const q = raw.indexOf("?");
  let path = q === -1 ? raw : raw.slice(0, q);
  const authority = /^(https?:\/\/)([^/]*)(.*)$/i.exec(path);
  if (authority) {
    const host = authority[2].split("@").pop();
    if (!host) return;
    if (host !== authority[2]) warn(removed);
    path = base ? authority[3] : authority[1] + host + authority[3];
  } else if (base) path = path.replace(/^\{\{[\w.-]+\}\}(?=\/|$)/, "");
  if (base) path = base + (path ? "/" + path.replace(/^\/+/, "") : "");
  path = path.replace(/\/:([A-Za-z_][\w.-]*)(?=\/|$)/g, "/{{$1}}");
  const query = q === -1 ? "" : raw.slice(q + 1);
  const appended = req.params.map(encodePair).join("&");
  const params = cleanPairs([query, appended].filter(Boolean).join("&"), warn);
  const url = path + (params ? "?" + params : "");
  if (!path || url.length > 8192) return;
  if (!base && !/^https?:\/\//i.test(path))
    warn("Set the base URL or supply a target environment.");
  return url;
}

export function convertRequest(req: CollectionRequest, base: string) {
  const warnings = new Set(req.warnings);
  const warn: Warn = (message) => warnings.add(message);
  const method = req.method.toUpperCase() as ApiRequestDefinition["method"];
  if (!supported.has(method)) return;
  const url = requestUrl(req, base, warn);
  if (!url) return;
  const headers = new Map<string, Pair>();
  for (const { name, value } of req.headers) {
    const key = name.trim();
    if (sensitive.test(key) || restricted.test(key)) {
      warn(removed);
      continue;
    }
    if (
      !/^[!#$%&'*+.^_\x60|~\w-]+$/.test(key) ||
      /[\r\n]/.test(value) ||
      value.length > 8192
    ) {
      warn("An invalid header was omitted.");
      continue;
    }
    headers.set(key.toLowerCase(), {
      name: key,
      value: normalizeVariables(value),
    });
  }
  if (headers.size > 50) return;
  const status = req.afterResponse
    ? literalStatus(req.afterResponse)
    : undefined;
  if (req.afterResponse)
    warn(
      status
        ? "Only the literal status check was converted."
        : "Response script was skipped. Recreate its checks in the editor.",
    );
  const api: ApiRequestDefinition = {
    method,
    url,
    headers: Object.fromEntries(
      Array.from(headers.values(), (h) => [h.name, h.value]),
    ),
    assertions: { status: status ?? 200 },
  };
  if (req.body) {
    if (method === "GET" || method === "HEAD")
      warn("GET and HEAD bodies are omitted.");
    else {
      const body = cleanBody(
        req.body,
        headers.get("content-type")?.value ?? "",
        warn,
      );
      if (body !== undefined) {
        if (new TextEncoder().encode(body).length > 1024 * 1024) return;
        api.body = body;
      }
    }
  }
  const text = [url, ...Object.values(api.headers ?? {}), api.body ?? ""].join(
    "\n",
  );
  if (/\{\{/.test(text)) warn(manual);
  if (/\{\{|\{%/.test(text.replace(/\{\{[\w.-]+\}\}/g, "")))
    warn("Dynamic templates need manual replacement.");
  return { api, warnings: [...warnings] };
}
