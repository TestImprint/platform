// Project and package names, versions, purls, dependency edges and tool output
// remain in memory. Persist only this bounded, workspace-keyed inventory view.
export type SbomComponentSummary = {
  index: number;
  id: string;
  ecosystem: string;
  fingerprint: string;
  advisoryAvailable: boolean;
};

export type SbomSummary = {
  format: "cyclonedx-json";
  specVersion: "1.6" | "1.7";
  total: number;
  npmEligible: number;
  ecosystems: Record<string, number>;
  components: SbomComponentSummary[];
};

export type SbomCoordinate = { index: number; purl: string; name: string; version: string };

type Row = Record<string, unknown>;
type Fingerprint = (...parts: string[]) => string;

const maxBytes = 4 * 1024 * 1024;
const maxComponents = 2_000;
const maxDepth = 12;
const publicEcosystems = new Set([
  "npm", "pypi", "maven", "golang", "gem", "cargo", "nuget", "composer",
  "deb", "rpm", "apk", "generic", "docker", "github",
]);
const npmSegment = /^[a-z0-9][a-z0-9._~-]{0,127}$/;
const npmVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function invalid(): never { throw new Error("Incomplete or unsupported CycloneDX JSON SBOM."); }
function object(value: unknown): Row {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Row;
}
function valueString(value: unknown, maxLength = 512): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) invalid();
  return value;
}
function optionalString(value: unknown, maxLength = 512): string | undefined {
  return value === undefined ? undefined : valueString(value, maxLength);
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > maxComponents) invalid();
  return value;
}

function readDocument(raw: unknown): Row {
  let json: string;
  try { json = typeof raw === "string" ? raw : JSON.stringify(raw); }
  catch { invalid(); }
  if (!json || Buffer.byteLength(json) > maxBytes) invalid();
  try { return object(JSON.parse(json)); }
  catch { invalid(); }
}

function ecosystem(purl?: string): string {
  if (!purl) return "unidentified";
  const kind = /^pkg:([a-z][a-z0-9.+-]{0,31})\/.+/.exec(purl)?.[1];
  if (!kind) invalid();
  return publicEcosystems.has(kind) ? kind : "other";
}

// Only this conservative subset is sent to OSV. In particular, qualifiers,
// subpaths, ranges and guessed ecosystems are never treated as installed npm
// packages. The BOM's name and version must corroborate the purl.
function npmCoordinate(component: Row, purl?: string): Omit<SbomCoordinate, "index"> | null {
  if (!purl?.startsWith("pkg:npm/")) return null;
  if (purl.includes("?") || purl.includes("#")) return null;
  const encoded = purl.slice("pkg:npm/".length);
  const at = encoded.lastIndexOf("@");
  if (at < 1) return null;
  const path = encoded.slice(0, at);
  const version = encoded.slice(at + 1);
  if (version.length > 128 || !npmVersion.test(version) || component.version !== version) return null;
  const segments = path.split("/");
  let name: string;
  let scope: string | undefined;
  if (segments.length === 1 && npmSegment.test(segments[0])) {
    name = segments[0];
  } else if (segments.length === 2 && segments[0].startsWith("%40") &&
    npmSegment.test(segments[0].slice(3)) && npmSegment.test(segments[1])) {
    scope = "@" + segments[0].slice(3);
    name = scope + "/" + segments[1];
  } else return null;
  const componentName = component.name;
  const group = component.group;
  if (componentName !== name && !(scope && componentName === segments[1] && group === scope)) return null;
  if (group !== undefined && group !== "" && group !== scope) return null;
  return { purl, name, version };
}

export function parseSecuritySbom(raw: unknown, identify: Fingerprint): {
  summary: SbomSummary;
  coordinates: SbomCoordinate[];
} {
  const document = readDocument(raw);
  if (document.bomFormat !== "CycloneDX" ||
    (document.specVersion !== "1.6" && document.specVersion !== "1.7")) invalid();
  const specVersion = document.specVersion;
  const components: SbomComponentSummary[] = [];
  const coordinates: SbomCoordinate[] = [];
  const counts = new Map<string, number>();
  const references = new Set<string>();
  const occurrences = new Map<string, number>();
  let targetChildren: unknown;

  if (document.metadata !== undefined) {
    const metadata = object(document.metadata);
    if (metadata.component !== undefined) {
      const target = object(metadata.component);
      const ref = optionalString(target["bom-ref"]);
      if (ref) references.add(ref);
      targetChildren = target.components;
    }
  }

  function visit(items: unknown, depth: number): void {
    if (depth > maxDepth) invalid();
    for (const rawComponent of list(items)) {
      if (components.length >= maxComponents) invalid();
      const component = object(rawComponent);
      const type = valueString(component.type, 64);
      const name = valueString(component.name);
      const group = component.group === "" ? undefined : optionalString(component.group);
      const version = component.version === "" ? undefined : optionalString(component.version);
      const ref = optionalString(component["bom-ref"]);
      const purl = optionalString(component.purl);
      if (ref) {
        if (references.has(ref)) invalid();
        references.add(ref);
      }
      if (purl && [...purl].some(char => {
        const code = char.charCodeAt(0);
        return code < 33 || code > 126 || code === 92;
      })) invalid();
      const kind = ecosystem(purl);
      const index = components.length;
      const coordinate = npmCoordinate(component, purl);
      const identity = JSON.stringify([type, group ?? "", name, version ?? "", purl ?? ""]);
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      const fingerprint = identify("cyclonedx-component-v1", identity, ref ?? "occurrence:" + occurrence);
      components.push({ index, id: "Component " + (index + 1), ecosystem: kind,
        fingerprint, advisoryAvailable: !!coordinate });
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      if (coordinate) coordinates.push({ index, ...coordinate });
      if (component.components !== undefined) visit(component.components, depth + 1);
    }
  }
  if (targetChildren !== undefined) visit(targetChildren, 0);
  if (document.components !== undefined) visit(document.components, 0);
  const ecosystems = Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b, "en")));
  return { summary: { format: "cyclonedx-json", specVersion, total: components.length,
    npmEligible: coordinates.length, ecosystems, components }, coordinates };
}
