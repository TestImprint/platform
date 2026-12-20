import { Worker } from "node:worker_threads";
import { inflateRawSync } from "node:zlib";
import { PNG } from "pngjs";
import type { AdvancedStepDefinition } from "./advanced-types";

type DownloadConfig = Extract<AdvancedStepDefinition, { kind: "downloadCheck" }>;
function crc32(bytes: Buffer): number { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
export function inspectZip(bytes: Buffer, maxUncompressedBytes = 25 * 1024 * 1024): Map<string, Buffer> {
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) { end = at; break; }
  if (end < 0) throw new Error("ZIP central directory is missing.");
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) throw new Error("Multi-disk ZIP files are unsupported.");
  const count = bytes.readUInt16LE(end + 10), length = bytes.readUInt32LE(end + 12), offset = bytes.readUInt32LE(end + 16);
  if (count > 100 || count === 0xffff || offset + length !== end || bytes.readUInt16LE(end + 8) !== count) throw new Error("ZIP64, invalid directories, or more than 100 ZIP entries are unsupported.");
  const result = new Map<string, Buffer>(); let at = offset, expanded = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) throw new Error("Invalid ZIP directory entry.");
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10), expectedCrc = bytes.readUInt32LE(at + 16), compressed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24), nameSize = bytes.readUInt16LE(at + 28), extraSize = bytes.readUInt16LE(at + 30), commentSize = bytes.readUInt16LE(at + 32), local = bytes.readUInt32LE(at + 42), mode = bytes.readUInt32LE(at + 38) >>> 16;
    if (at + 46 + nameSize + extraSize + commentSize > end || ![0, 8].includes(method) || flags & 1 || flags & 0x40 || size === 0xffffffff || compressed === 0xffffffff || local === 0xffffffff || (mode & 0xf000) === 0xa000) throw new Error("Encrypted, linked, ZIP64, or unsupported ZIP entry.");
    const name = bytes.subarray(at + 46, at + 46 + nameSize).toString("utf8");
    if (!name || name.length > 300 || name.startsWith("/") || name.includes("\\") || name.includes("\0") || /^[A-Za-z]:/.test(name) || name.split("/").some((part) => part === "..") || result.has(name)) throw new Error("Unsafe or duplicate ZIP entry name.");
    expanded += size; if (expanded > maxUncompressedBytes || compressed > 10 * 1024 * 1024) throw new Error("ZIP expansion exceeds the configured limit.");
    if (local + 30 > offset || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 8) !== method || bytes.readUInt16LE(local + 6) !== flags) throw new Error("ZIP local/central headers do not match.");
    const localNameSize = bytes.readUInt16LE(local + 26), localExtraSize = bytes.readUInt16LE(local + 28), start = local + 30 + localNameSize + localExtraSize;
    if (start + compressed > offset || bytes.subarray(local + 30, local + 30 + localNameSize).toString("utf8") !== name) throw new Error("Invalid ZIP content bounds or name.");
    const packed = bytes.subarray(start, start + compressed); const content = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, Math.min(size + 1, maxUncompressedBytes)) });
    if (content.length !== size || crc32(content) !== expectedCrc) throw new Error("ZIP entry size/checksum mismatch.");
    result.set(name, content); at += 46 + nameSize + extraSize + commentSize;
  }
  if (at !== end) throw new Error("Unexpected ZIP directory content."); return result;
}
async function inspectPdf(bytes: Buffer, expected: NonNullable<DownloadConfig["pdf"]>, signal?: AbortSignal): Promise<{ pageCount: number }> {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Download is not a PDF.");
  signal?.throwIfAborted();
  // Isolate untrusted PDF decoding and enforce time/memory limits. The worker receives bytes, never URLs.
  const worker = new Worker(`const { parentPort,workerData }=require('node:worker_threads');globalThis.fetch=()=>Promise.reject(new Error('External PDF resources disabled'));(async()=>{let parser;try{const{PDFParse}=await import('pdf-parse');parser=new PDFParse({data:new Uint8Array(workerData.bytes),isEvalSupported:false,disableFontFace:true,useWorkerFetch:false,enableXfa:false,verbosity:0});const info=await parser.getInfo();if(info.total>500)throw new Error('PDF exceeds 500 pages');if(workerData.expected.pageCount!==undefined&&info.total!==workerData.expected.pageCount)throw new Error('PDF page count assertion failed');if(workerData.expected.containsText!==undefined){const result=await parser.getText();if(result.text.length>5000000)throw new Error('PDF text exceeds 5MB');if(!result.text.includes(workerData.expected.containsText))throw new Error('PDF text assertion failed')}parentPort.postMessage({ok:true,pageCount:info.total})}catch(error){parentPort.postMessage({ok:false,error:error.message})}finally{await parser?.destroy()}})()`, { eval: true, workerData: { bytes: Uint8Array.from(bytes), expected }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
  try { return await new Promise((resolve, reject) => {
    const done = (callback: () => void) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); callback(); };
    const abort = () => done(() => reject(new Error("PDF parsing aborted.")));
    const timer = setTimeout(() => done(() => reject(new Error("PDF parsing timed out."))), 15000);
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("error", (error) => done(() => reject(error)));
    worker.once("exit", (code) => { if (code) done(() => reject(new Error("PDF parser exited before completion."))); });
    worker.once("message", (result: { ok: boolean; error?: string; pageCount: number }) => done(() => result.ok ? resolve({ pageCount: result.pageCount }) : reject(new Error(result.error || "PDF parsing failed."))));
  }); } finally { await worker.terminate(); }
}
export async function assertDownloadFormats(bytes: Buffer, config: DownloadConfig, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const details: Record<string, unknown> = {};
  if (config.pdf) details.pdf = await inspectPdf(bytes, config.pdf, signal);
  if (config.image) {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error("Download is not a PNG image.");
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20); if (!width || !height || width * height > 16_000_000) throw new Error("PNG dimensions exceed 16 million pixels.");
    const image = PNG.sync.read(bytes); if (config.image.width !== undefined && image.width !== config.image.width || config.image.height !== undefined && image.height !== config.image.height) throw new Error("PNG dimension assertion failed."); details.image = { format: "png", width: image.width, height: image.height };
  }
  if (config.zip) { const entries = inspectZip(bytes, config.zip.maxUncompressedBytes); if (config.zip.entries?.some((name) => !entries.has(name))) throw new Error("ZIP required entry is missing."); for (const item of config.zip.contains || []) if (!entries.get(item.entry)?.toString("utf8").includes(item.text)) throw new Error("ZIP entry text assertion failed."); details.zip = { entryCount: entries.size, expandedBytes: [...entries.values()].reduce((total, item) => total + item.length, 0) }; }
  return details;
}
