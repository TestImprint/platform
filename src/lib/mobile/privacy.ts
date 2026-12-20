import { redactApiEvidence } from "../runner/api-steps";

export function redactMobileText(value: string, secrets: string[]): string {
  return redactApiEvidence(value, secrets)
    .replace(/<[^>]{0,10000}>/g, (element) => /\b(?:secure|password)\s*=\s*['"](?:true|1)['"]|\btype\s*=\s*['"]password['"]|SecureTextField/i.test(element) ? element.replace(/\b(value|text|label)=(['"])[\s\S]*?\2/g, "$1=\"[REDACTED]\"") : element)
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+|basic\s+)?)[^\s<>"']+/gi, "$1[REDACTED]")
    .replace(/((?:password|access[_-]?token|refresh[_-]?token|token|api[_-]?key|credential|session|secret)\s*[=:]\s*["']?)[^\s<>"']+/gi, "$1[REDACTED]")
    .slice(0, 1024 * 1024);
}
