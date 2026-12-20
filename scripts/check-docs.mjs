import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";

// Resolve the parser through the app's declared react-markdown dependency so
// the check uses the installed CommonMark pipeline without adding a second one.
const require = createRequire(import.meta.url);
const markdownRoot = dirname(require.resolve("react-markdown"));
const [{ unified }, { default: remarkParse }, { default: remarkRehype }] = await Promise.all(["unified", "remark-parse", "remark-rehype"].map((name) => import(pathToFileURL(require.resolve(name, { paths: [markdownRoot] })).href)));
const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeSlug);
const unwrap = (node) => ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
function literal(node) {
  node = unwrap(node);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(node.properties.filter(ts.isPropertyAssignment).map((item) => [item.name.getText().replace(/^['"]|['"]$/g, ""), literal(item.initializer)]));
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  throw new Error(`Documentation catalog must use static values (found ${ts.SyntaxKind[node.kind]}).`);
}
function catalog(source) {
  const parsed = ts.createSourceFile("docs.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found;
  const visit = (node) => { if (ts.isVariableDeclaration(node) && node.name.getText() === "DOC_SECTIONS" && node.initializer) found = literal(node.initializer); else ts.forEachChild(node, visit); };
  visit(parsed);
  if (!Array.isArray(found)) throw new Error("DOC_SECTIONS must expose the public documentation catalog.");
  return found;
}
function walk(node, fn) { fn(node); for (const child of node.children || []) walk(child, fn); }
async function sourceLinks(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await sourceLinks(file));
    else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      const parsed = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node) => {
        if (ts.isJsxAttribute(node) && ["href", "to"].includes(node.name.getText(parsed)) && node.initializer) {
          let value = node.initializer;
          if (ts.isJsxExpression(value) && value.expression) value = unwrap(value.expression);
          if (ts.isStringLiteralLike(value) && /^\/docs(?:\/|[?#]|$)/.test(value.text) && !/[${}]/.test(value.text)) result.push({ href: value.text, file, line: parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1 });
        }
        ts.forEachChild(node, visit);
      };
      visit(parsed);
    }
  }
  return result;
}
export async function checkDocumentation(root = process.cwd()) {
  root = resolve(root);
  const docsDirectory = join(root, "docs"), errors = [], entries = await readdir(docsDirectory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => join(docsDirectory, entry.name));
  const publicFiles = new Map(files.map((file) => [relative(docsDirectory, file), file]));
  const source = await readFile(join(root, "src/lib/docs.ts"), "utf8"), sections = catalog(source), registered = new Set();
  for (const section of sections) {
    if (typeof section.label !== "string" || !section.label.trim() || !Array.isArray(section.pages)) { errors.push("DOC_SECTIONS has an invalid section label or pages list."); continue; }
    for (const page of section.pages) {
      if (typeof page.slug !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(page.slug) || typeof page.title !== "string" || !page.title.trim()) { errors.push(`DOC_SECTIONS contains an invalid page in ${section.label}.`); continue; }
      if (registered.has(page.slug)) errors.push(`DOC_SECTIONS duplicates /docs/${page.slug}.`);
      registered.add(page.slug);
      if (!publicFiles.has(`${page.slug}.md`)) errors.push(`DOC_SECTIONS /docs/${page.slug} has no public docs/${page.slug}.md file.`);
    }
  }
  for (const name of publicFiles.keys()) { const slug = name.slice(0, -3); if (!registered.has(slug)) errors.push(`Public docs/${name} is missing from DOC_SECTIONS navigation.`); }
  const ids = new Map(), links = [];
  for (const file of files) {
    const tree = processor.runSync(processor.parse({ value: await readFile(file, "utf8"), path: file })), anchors = new Set();
    let h1 = 0;
    walk(tree, (node) => {
      if (node.type !== "element") return;
      if (node.tagName === "h1") h1++;
      if (typeof node.properties?.id === "string") anchors.add(node.properties.id);
      if (["a", "img"].includes(node.tagName)) { const href = node.properties?.[node.tagName === "a" ? "href" : "src"]; if (typeof href === "string") links.push({ href, file, line: node.position?.start.line || 1, image: node.tagName === "img", alt: node.properties?.alt, caption: node.properties?.title }); }
    });
    if (!h1) errors.push(`${relative(root, file)} has no readable level-one title.`);
    ids.set(file, anchors);
  }
  // Repository entry points can link into the public docs as .md files.
  for (const name of ["README.md", "CONTRIBUTING.md"]) {
    let content; try { content = await readFile(join(root, name), "utf8"); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const tree = processor.runSync(processor.parse(content));
    walk(tree, (node) => { const href = node.properties?.href; if (node.type === "element" && node.tagName === "a" && typeof href === "string" && (/^\/?docs(?:\/|$)/.test(href) || /^\/docs(?:\/|$)/.test(href))) links.push({ href, file: join(root, name), line: node.position?.start.line || 1 }); });
  }
  links.push(...await sourceLinks(join(root, "src")));
  let localLinks = 0, images = 0;
  for (const { href, file, line, image, alt, caption } of links) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href) || !href) continue;
    const where = `${relative(root, file)}:${line}`;
    if (image || /^\/docs\/images(?:\/|$)/.test(href)) {
      if (image) images++;
      if (image && (typeof alt !== "string" || !alt.trim())) errors.push(`${where} documentation screenshot needs nonempty descriptive alt text: ${href}`);
      if (image && (typeof caption !== "string" || caption.trim().length < 24 || (caption.match(/\p{L}+/gu) || []).length < 4)) errors.push(`${where} documentation screenshot needs a meaningful caption explaining the view: ${href}`);
      let path;
      try { path = decodeURIComponent(href); } catch { errors.push(`${where} has an invalid encoded screenshot path: ${href}`); continue; }
      const prefix = "/docs/images/", segments = path.startsWith(prefix) ? path.slice(prefix.length).split("/") : [];
      if (!segments.length || segments.some((part) => !part || part === "." || part === "..") || /[\\\x00-\x1f?#%]/.test(path) || !/\.(?:png|jpe?g|webp)$/i.test(path)) { errors.push(`${where} has an unsafe or unsupported screenshot path; use /docs/images/ without path escapes: ${href}`); continue; }
      const directory = resolve(root, "public/docs/images"), asset = resolve(directory, ...segments), rel = relative(directory, asset);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) { errors.push(`${where} screenshot path escapes public/docs/images: ${href}`); continue; }
      try {
        const canonicalDirectory = await realpath(directory), canonicalAsset = await realpath(asset), canonicalRelative = relative(canonicalDirectory, canonicalAsset), info = await stat(canonicalAsset);
        if (canonicalRelative.startsWith("..") || isAbsolute(canonicalRelative)) errors.push(`${where} screenshot path escapes public/docs/images through a symlink: ${href}`);
        else if (!info.isFile() || !info.size) errors.push(`${where} screenshot asset must be a nonempty image file: ${href}`);
      } catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) errors.push(`${where} points to a missing screenshot asset: ${href}`); else throw error; }
      continue;
    }
    const hash = href.indexOf("#"), beforeHash = hash < 0 ? href : href.slice(0, hash);
    let fragment, pathname;
    try { fragment = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1)); pathname = decodeURIComponent(beforeHash.split("?")[0]); } catch { errors.push(`${where} has an invalid encoded documentation link: ${href}`); continue; }
    let destination;
    if (/^\/docs(?:\/|$)/.test(pathname)) {
      const slug = pathname.replace(/^\/docs\/?/, "").replace(/\/$/, "") || "index";
      if (slug.includes("/") || slug.includes("\\")) { errors.push(`${where} points outside the public top-level docs route: ${href}`); continue; }
      destination = publicFiles.get(`${slug.replace(/\.md$/i, "")}.md`);
      if (!destination) { errors.push(`${where} points to a missing public guide: ${href}`); continue; }
    } else if (isAbsolute(pathname)) continue; // Other application/API routes are outside this check.
    else if (!pathname) destination = file;
    else {
      const candidate = resolve(dirname(file), pathname), extension = extname(candidate);
      if (extension && extension.toLowerCase() !== ".md") continue;
      destination = pathname.endsWith("/") ? join(candidate, "index.md") : extension ? candidate : `${candidate}.md`;
      if (!publicFiles.has(relative(docsDirectory, destination))) { errors.push(`${where} points to a missing or non-public guide: ${href}`); continue; }
      destination = publicFiles.get(relative(docsDirectory, destination));
    }
    localLinks++;
    if (fragment && !ids.get(destination)?.has(fragment)) errors.push(`${where} points to a missing heading in ${relative(root, destination)}: ${href}`);
  }
  return { errors, publicPages: files.length, catalogPages: registered.size, localLinks, images };
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const root = process.argv[2] === "--root" ? process.argv[3] : process.cwd();
  if (process.argv.length > 2 && (process.argv[2] !== "--root" || !root)) throw new Error("Usage: node scripts/check-docs.mjs [--root path]");
  const result = await checkDocumentation(root);
  if (result.errors.length) { console.error(`Documentation validation failed (${result.errors.length} issue${result.errors.length === 1 ? "" : "s"}):\n${result.errors.map((message) => `- ${message}`).join("\n")}`); process.exitCode = 1; }
  else console.log(`Documentation links passed: ${result.publicPages} public pages, ${result.catalogPages} navigation entries, ${result.localLinks} local links/headings, and ${result.images} captioned screenshots.`);
}
