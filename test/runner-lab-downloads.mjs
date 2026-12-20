import assert from "node:assert/strict";
import { createServer } from "node:http";
import { deflateRawSync } from "node:zlib";
import { chromium } from "playwright";
import { executeStep, createRunnerContext } from "../src/lib/runner/step-executor.ts";
import { assertDownloadFormats, inspectZip } from "../src/lib/runner/advanced-downloads.ts";

function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
function zip(name, text) {
  const raw = Buffer.from(text), bytes = deflateRawSync(raw), fileName = Buffer.from(name), crc = crc32(raw);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(fileName.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(fileName.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + fileName.length, 12); end.writeUInt32LE(30 + fileName.length + bytes.length, 16);
  return Buffer.concat([local, fileName, bytes, central, fileName, end]);
}
const files = new Map();
const server = createServer((request, response) => { const file = files.get(request.url); if (file) { response.writeHead(200, { "Content-Type": file.type, "Content-Disposition": `attachment; filename="${file.name}"` }); response.end(file.bytes); return; } response.setHeader("Content-Type", "text/html"); response.end('<h1>Download checks</h1><a id="pdf" href="/document">PDF</a><a id="png" href="/image">PNG</a><a id="zip" href="/archive">ZIP</a>'); });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage(); await page.setContent('<h1>Invoice 2026</h1><p>Total paid: $42</p>');
  const pdf = await page.pdf({ format: "A4" }), png = await page.screenshot(); const archive = zip("reports/invoice.txt", "Invoice 2026\nTotal paid: $42");
  files.set("/document", { name: "invoice.pdf", type: "application/pdf", bytes: pdf }); files.set("/image", { name: "image.png", type: "image/png", bytes: png }); files.set("/archive", { name: "invoice.zip", type: "application/zip", bytes: archive });
  await page.goto(base); const context = createRunnerContext();
  const step = (selector, options) => ({ id: crypto.randomUUID(), action: "advanced", selector, tag_name: "", timestamp: 0, url: base, source: "test", advanced: { kind: "downloadCheck", ...options } });
  const pdfStep = step("#pdf", { pdf: { pageCount: 1, containsText: "Invoice 2026" } }); await executeStep(page, pdfStep, context); assert.equal(context.advancedResults[pdfStep.id].details.pdf.pageCount, 1);
  await assert.rejects(executeStep(page, step("#pdf", { pdf: { pageCount: 2 } }), context), /PDF page count assertion failed/);
  const imageStep = step("#png", { image: { format: "png", width: 1280, height: 720 } }); await executeStep(page, imageStep, context); assert.deepEqual(context.advancedResults[imageStep.id].details.image, { format: "png", width: 1280, height: 720 });
  await assert.rejects(executeStep(page, step("#png", { image: { format: "png", width: 390 } }), context), /dimension assertion/);
  const zipStep = step("#zip", { zip: { entries: ["reports/invoice.txt"], contains: [{ entry: "reports/invoice.txt", text: "Total paid: $42" }] } }); await executeStep(page, zipStep, context); assert.equal(context.advancedResults[zipStep.id].details.zip.entryCount, 1);
  await assert.rejects(executeStep(page, step("#zip", { zip: { entries: ["missing.csv"] } }), context), /required entry/);
  assert.throws(() => inspectZip(zip("../outside.txt", "never extracted")), /Unsafe/);
  assert.throws(() => inspectZip(zip("huge.txt", "a".repeat(10000)), 100), /expansion/);
  const corrupt = Buffer.from(archive); corrupt[corrupt.length - 22 - Buffer.byteLength("reports/invoice.txt") - 46 + 16] ^= 1; assert.throws(() => inspectZip(corrupt), /checksum/);
  await assert.rejects(assertDownloadFormats(Buffer.from("not-a-pdf"), { kind: "downloadCheck", pdf: { pageCount: 1 } }), /not a PDF/);
  await assert.rejects(assertDownloadFormats(pdf, { kind: "downloadCheck", pdf: { pageCount: 1 } }, AbortSignal.abort()), /abort/i);
  console.log("Runner download checks passed: real Chromium PDF text/pages, PNG dimensions, ZIP content, failure assertions, unsafe paths, CRC, expansion bounds and cancellation.");
} finally { await browser.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
