import { SaxesParser } from "saxes";

const severityByCode = ["info", "low", "moderate", "high", "critical"] as const;
const root = "NessusClientData_v2";

function invalid(): never {
  // The parser's diagnostic may contain private text from the report.
  throw new Error("Expected a Nessus v2 XML report with findings for each host.");
}

// Only structural attributes and exact CVE IDs contribute to the summary.
// Never retain policy settings, host properties, service details, plugin output
// or free text.
export function readNessusReport(raw: unknown, maxEntries: number) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 4 * 1024 * 1024) invalid();
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: "1.0", forceXMLVersion: true });
  const stack: string[] = [];
  const hosts = new Set<string>();
  const plugins = new Map<string, {
    code: number; hosts: Set<string>; cves: Set<string>; cvesTruncated: boolean;
  }>();
  let reportSeen = false, elements = 0, entries = 0;
  let host = "", hostEntries = 0;
  let itemPluginId: string | undefined;
  let cveText = "", cveOverflow = false, cveAllowed = false;
  parser.on("error", invalid);
  parser.on("doctype", invalid);
  parser.on("processinginstruction", invalid);
  parser.on("xmldecl", ({ version, encoding }) => {
    if (version !== "1.0" || (encoding && !/^(utf-?8|us-ascii)$/i.test(encoding))) invalid();
  });
  parser.on("opentagstart", () => {
    if (++elements > 100_000 || stack.length >= 32) invalid();
  });
  parser.on("opentag", node => {
    const parent = stack.at(-1);
    const tag = node.name;
    const attr = (name: string) => node.attributes[name]?.value;
    if (Object.keys(node.attributes).length > 100) invalid();
    if (parent === undefined) {
      if (tag !== root || node.uri) invalid();
    } else if (tag === "Report") {
      if (parent !== root || node.uri || reportSeen) invalid();
      reportSeen = true;
    } else if (tag === "ReportHost") {
      if (parent !== "Report" || node.uri) invalid();
      host = attr("name")?.trim();
      if (!host || host.length > 512) invalid();
      hosts.add(host);
      hostEntries = 0;
    } else if (tag === "ReportItem") {
      if (parent !== "ReportHost" || node.uri || ++entries > maxEntries) invalid();
      const id = attr("pluginID"), severity = attr("severity");
      if (!/^[1-9]\d{0,9}$/.test(id) || !/^[0-4]$/.test(severity)) invalid();
      const entry = plugins.get(id) ?? {
        code: 0, hosts: new Set<string>(), cves: new Set<string>(), cvesTruncated: false,
      };
      entry.code = Math.max(entry.code, Number(severity));
      entry.hosts.add(host);
      plugins.set(id, entry);
      itemPluginId = id;
      hostEntries++;
    } else if (tag === "cve" && parent === "ReportItem") {
      cveText = "";
      cveOverflow = false;
      cveAllowed = !node.uri;
    } else if (parent === "cve" && stack.at(-2) === "ReportItem") {
      cveAllowed = false;
    } else if (tag === root || parent === "Report" || (parent === "ReportHost" && tag !== "HostProperties")) {
      invalid();
    }
    stack.push(tag);
  });
  const appendCve = (value: string) => {
    if (stack.at(-1) !== "cve" || stack.at(-2) !== "ReportItem" || !cveAllowed || cveOverflow) return;
    if (cveText.length + value.length > 64) {
      cveText = "";
      cveOverflow = true;
    } else cveText += value;
  };
  parser.on("text", appendCve);
  parser.on("cdata", appendCve);
  parser.on("closetag", () => {
    const tag = stack.pop();
    if (tag === "cve" && stack.at(-1) === "ReportItem" && cveAllowed && !cveOverflow && itemPluginId) {
      const value = cveText.trim().toUpperCase();
      if (/^CVE-\d{4}-\d{4,55}$/.test(value)) {
        const entry = plugins.get(itemPluginId)!;
        if (!entry.cves.has(value)) {
          if (entry.cves.size < 20) entry.cves.add(value);
          else {
            entry.cvesTruncated = true;
            const largest = [...entry.cves].sort().at(-1)!;
            if (value < largest) {
              entry.cves.delete(largest);
              entry.cves.add(value);
            }
          }
        }
      }
    }
    if (tag === "cve") cveAllowed = false;
    if (tag === "ReportItem") itemPluginId = undefined;
    if (tag === "ReportHost" && !hostEntries) invalid();
  });
  parser.write(raw).close();
  // A policy-only export, an empty host or an empty report cannot pass a gate.
  if (!entries) invalid();
  return {
    hosts,
    plugins: Array.from(plugins, ([pluginId, item]) => ({
      pluginId, severity: severityByCode[item.code], affectedHosts: item.hosts.size,
      ...(item.cves.size > 0 && { cves: [...item.cves].sort() }),
      ...(item.cvesTruncated && { cvesTruncated: true }),
    })),
  };
}
