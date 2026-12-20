import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDocumentation } from "../scripts/check-docs.mjs";
const root = await mkdtemp(join(tmpdir(), "testimprint-doc-links-"));
const write = async (name, content) => { const file = join(root, name); await mkdir(join(file, ".."), { recursive: true }); await writeFile(file, content); };
try {
  await write("src/lib/docs.ts", 'export const DOC_SECTIONS = [{label:"Guides",pages:[{slug:"index",title:"Welcome"},{slug:"guide",title:"Guide"}]}] as const;');
  await write("src/Nav.tsx", 'export const Nav = () => <a href="/docs/guide#repeat-1">Read the guide</a>;');
  await write("docs/index.md", '# Welcome\n\n[Guide](./guide.md#repeat-1)\n\n```md\n[not a real link](missing-code-example.md)\n```\n\n`[also not a link](missing-inline-example.md)`\n');
  await write("docs/guide.md", '# A guide\n\n## Repeat\n\n## Repeat\n\n[Back](/docs/index)\n\n[Reference][start]\n\n[start]: ./index.md#welcome\n');
  await write("README.md", '[Application documentation](docs/guide.md#repeat)');
  assert.deepEqual((await checkDocumentation(root)).errors, [], "Normal/reference/fragment links and duplicate heading slugs resolve; code examples are not links.");
  const originalIndex = await readFile(join(root, "docs/index.md"), "utf8"), png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await write("public/docs/images/demo.png", png); await write("public/docs/outside.png", png); await write("public/docs/images/empty.png", Buffer.alloc(0)); await write("private-demo.png", png);
  await symlink(join(root, "private-demo.png"), join(root, "public/docs/images/escaped.png"));
  const caption = "Documentation demo: choose the report producer and review the preserved result outcomes.", alt = "Demo report import form and outcomes";
  const image = (src, description = alt, title = caption) => `\n![${description}](${src}${title == null ? "" : ` "${title}"`})\n`;
  await write("docs/index.md", originalIndex + image("/docs/images/demo.png") + '\n[Open the screenshot at full size](/docs/images/demo.png)\n' + '\n```md\n![](/docs/images/ignored-missing.png)\n```\n');
  let imageResult = await checkDocumentation(root); assert.deepEqual(imageResult.errors, []); assert.equal(imageResult.images, 1, "Only real rendered screenshot images are validated.");
  for (const [src, description, title, expected] of [
    ["/docs/images/demo.png", "", caption, "nonempty descriptive alt"],
    ["/docs/images/demo.png", alt, null, "meaningful caption"],
    ["/docs/images/demo.png", alt, "", "meaningful caption"],
    ["/docs/images/demo.png", alt, "Screenshot", "meaningful caption"],
    ["/docs/images/missing.png", alt, caption, "missing screenshot asset"],
    ["/docs/images/../outside.png", alt, caption, "path escapes"],
    ["/docs/images/%2e%2e/outside.png", alt, caption, "path escapes"],
    ["/docs/images/empty.png", alt, caption, "nonempty image file"],
    ["/docs/images/escaped.png", alt, caption, "through a symlink"],
  ]) { await write("docs/index.md", originalIndex + image(src, description, title)); imageResult = await checkDocumentation(root); assert(imageResult.errors.some(error => error.includes(expected)), `${src}: expected ${expected}; got ${imageResult.errors.join("; ")}`); }
  await write("docs/index.md", originalIndex);
  await write("src/Nav.tsx", 'export const Nav = () => <a href="/docs/nonexistent">Missing route</a>;');
  let result = await checkDocumentation(root); assert(result.errors.some((error) => error.includes("missing public guide") && error.includes("nonexistent")));
  await write("src/Nav.tsx", 'export const Nav = () => <a href="/docs/guide#no-such-heading">Missing heading</a>;');
  result = await checkDocumentation(root); assert(result.errors.some((error) => error.includes("missing heading") && error.includes("no-such-heading")));
  await write("docs/index.md", '# Welcome\n\n[Private planning note](./internal/plan.md)\n'); await write("docs/internal/plan.md", '# Internal planning\n');
  result = await checkDocumentation(root); assert(result.errors.some((error) => error.includes("non-public guide") && error.includes("internal/plan.md")), "Private nested plans cannot become public documentation links.");
  await write("src/lib/docs.ts", 'export const DOC_SECTIONS = [{label:"Guides",pages:[{slug:"not-written",title:"Not written"}]}];');
  result = await checkDocumentation(root); assert(result.errors.some((error) => error.includes("no public docs/not-written.md")));
  console.log("Documentation link regression passed: real Markdown/reference links, heading fragments, duplicate headings, ignored code examples, missing navigation/routes, private nested documents, captioned image assets, missing alt/captions, empty files and literal/encoded/symlink escapes.");
} finally { await rm(root, { recursive: true, force: true }); }
