import { redactSnapshotText } from "./snapshots";

// Qase appends a potentially multiline Data field to the action. Drop it in
// full, then mask common inline credentials and identifiers in the remainder.
export function redact(value: string, apiKey = "") {
  const action = value.split(/(?:^|\r?\n)[ \t]*Data\s*:/i, 1)[0];
  return redactSnapshotText(action, [apiKey])
    .replace(/https?:\/\/[^\s<>"']+/gi, "[URL]")
    .replace(/[^\s<>"'@]{1,128}@[^\s<>"'@]{1,255}\.[\w.-]+/gu, "[email]")
    .replace(/\b(?:Bearer\s+[^\s"',]+|Basic\s+[\w+/]{8,}={0,2})/gi, "[credential]")
    .replace(/\b(?:sk-|qvk_|ghp_|eyJ)[\w.-]{5,}/g, "[credential]")
    .replace(/\b(?:password|passwd|pwd|api[ _-]?key|authorization|cookie|(?:client[ _-]?)?secret|(?:access[ _-]?|refresh[ _-]?)?token|credential|session[ _-]?id)\b["']?\s*(?:[:=]|\bis\b|["'])[^\r\n]*/gi, "[credential]")
    .replace(/\b(?:type|input|fill|enter)\s+["'][^\r\n]*/gi, "[input omitted]")
    .replace(/\b(?:fill|type|send_?keys)(?:Async)?\s*\([^\r\n]*/gi, "[input omitted]")
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
}
