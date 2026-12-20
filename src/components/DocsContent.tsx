import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import { Link } from "@tanstack/react-router";
import { DOC_SECTIONS, getDoc, getDocTitle, listDocs } from "@/lib/docs";
import screenshotManifest from "../../public/docs/images/manifest.json";

type Heading = { id: string; title: string; nested: boolean };
function DocumentationScreenshot({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  const id = useId(), file = src.split("/").at(-1) || "";
  const metadata = (screenshotManifest.assets as Record<string, { width: number; height: number }>)[file];
  return <figure className="docs-screenshot"><a className="docs-screenshot-image" href={src} target="_blank" rel="noopener noreferrer" aria-label={`Open full-size screenshot: ${alt}`}><img src={src} alt={alt} width={metadata?.width} height={metadata?.height} loading="lazy" decoding="async" aria-describedby={caption ? id : undefined} /></a><figcaption id={id}>{caption && <span>{caption}</span>}<a href={src} target="_blank" rel="noopener noreferrer">View full-size image <span aria-hidden="true">↗</span></a></figcaption></figure>;
}
const markdownComponents: Components = {
  p: ({ children, node, ...props }) => node?.children.every((child) => child.type === "element" && child.tagName === "img" || child.type === "text" && !child.value.trim()) ? <>{children}</> : <p {...props}>{children}</p>,
  img: ({ src, alt, title, node: _node, ...props }) => typeof src === "string" && src.startsWith("/docs/images/") ? <DocumentationScreenshot src={src} alt={alt || ""} caption={title} /> : <img src={src} alt={alt} title={title} loading="lazy" {...props} />,
  a: ({ href, children, node: _node, ...rest }) => {
    if (!href || href.startsWith("#")) return <a href={href} {...rest}>{children}</a>;
    if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noreferrer noopener" {...rest}>{children}</a>;
    if (href.startsWith("/") && !/^\/docs(?:\/|$|#)/.test(href) || /^[a-z][a-z\d+.-]*:/i.test(href)) return <a href={href} {...rest}>{children}</a>;
    const [target, anchor] = href.split("#"), [path, query] = target.split("?");
    const normalized = path.replace(/^\/docs\/?/, "").replace(/^\.\//, "").replace(/\.md$/i, "");
    const to = normalized ? `/docs/${normalized}` : "/docs";
    if (query) return <a href={`${to}?${query}${anchor ? `#${anchor}` : ""}`} {...rest}>{children}</a>;
    return normalized ? <Link to="/docs/$slug" params={{ slug: normalized }} hash={anchor} {...rest}>{children}</Link> : <Link to="/docs" hash={anchor} {...rest}>{children}</Link>;
  },
  table: ({ children, node: _node, ...props }) => <div className="docs-table-scroll" tabIndex={0} role="region" aria-label="Scrollable documentation table"><table {...props}>{children}</table></div>,
};
const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeSlug, [rehypeAutolinkHeadings, { behavior: "wrap", properties: { className: "heading-anchor" } }] as [typeof rehypeAutolinkHeadings, { behavior: "wrap"; properties: { className: string } }]];

export default function DocsContent({ slug }: { slug: string }) {
  const doc = useQuery({ queryKey: ["documentation", slug], queryFn: () => getDoc(slug), staleTime: Infinity });
  const content = doc.data, title = getDocTitle(slug, content || undefined);
  const article = useRef<HTMLElement>(null), [headings, setHeadings] = useState<Heading[]>([]);
  const pages = DOC_SECTIONS.flatMap((section) => section.pages), position = pages.findIndex((page) => page.slug === slug);
  const previous = pages[position - 1], next = position >= 0 ? pages[position + 1] : undefined;
  const metadata = listDocs().find((page) => page.slug === slug);
  const readingMinutes = content ? Math.max(1, Math.ceil(content.split(/\s+/).length / 220)) : 0;
  useEffect(() => {
    if (!content || !article.current) return;
    const elements = Array.from(article.current.querySelectorAll<HTMLHeadingElement>("h2[id], h3[id]"));
    setHeadings(elements.map((element) => ({ id: element.id, title: element.textContent || "", nested: element.tagName === "H3" })));
    let anchor = window.location.hash.slice(1); try { anchor = decodeURIComponent(anchor); } catch { /* Ignore malformed encoded fragments. */ }
    if (anchor) { const target = document.getElementById(anchor); if (target && article.current.contains(target)) target.scrollIntoView(); }
  }, [content]);
  useEffect(() => { const previousTitle = document.title; document.title = `${title} · TestImprint documentation`; return () => { document.title = previousTitle; }; }, [title]);
  if (doc.isPending) return <p role="status" className="p-8 text-sm text-slate-400">Loading documentation…</p>;
  if (doc.error) return <div role="alert" className="rounded-xl border border-rose-400/20 p-6 text-sm text-slate-300"><p>This guide could not be loaded.</p><button onClick={() => void doc.refetch()} className="mt-4 text-cyan-300">Retry loading guide</button></div>;
  if (!content) return <section className="rounded-2xl border border-white/10 bg-white/[.02] p-7"><p className="text-[10px] uppercase tracking-widest text-cyan-300">Documentation</p><h1 className="mt-3 text-2xl font-semibold text-white">Guide not found</h1><p className="mt-3 break-words text-sm leading-7 text-slate-400">There is no published guide at /docs/{slug}. Search the guide library or return to the documentation home.</p><Link to="/docs" className="mt-5 inline-block text-sm text-cyan-300">Browse documentation →</Link></section>;
  const download = () => { const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" })); const link = document.createElement("a"); link.href = url; link.download = `${slug}.md`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 0); };
  const outline = <nav aria-label="On this page"><ul className="space-y-2.5">{headings.map((heading) => <li key={heading.id} className={heading.nested ? "pl-3" : ""}><a href={`#${heading.id}`} className="block text-xs leading-5 text-slate-500 transition hover:text-cyan-300">{heading.title}</a></li>)}</ul></nav>;
  return <div className="docs-reader space-y-7">
    <div className="docs-reader-tools flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5"><div className="flex items-center gap-2 text-xs"><Link to="/docs" className="text-slate-500 hover:text-cyan-300">Documentation</Link><span aria-hidden="true" className="text-slate-700">/</span><span className="text-slate-400">{metadata?.section || "Guide"}</span></div><div className="flex flex-wrap items-center gap-4 text-[11px]"><span className="text-slate-600">{readingMinutes} min read</span><button onClick={download} className="text-slate-400 hover:text-cyan-300">Download guide</button><button onClick={() => window.print()} className="text-slate-400 hover:text-cyan-300">Print guide</button></div></div>
    {headings.length > 0 && <details className="docs-inline-outline rounded-xl border border-white/10 p-4 xl:hidden"><summary className="cursor-pointer text-xs font-semibold text-slate-300">On this page</summary><div className="mt-4">{outline}</div></details>}
    <div className="grid min-w-0 gap-10 xl:grid-cols-[minmax(0,1fr)_170px]">
      <article ref={article} className="docs-article min-w-0 max-w-[76ch]"><ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={markdownComponents}>{content}</ReactMarkdown></article>
      {headings.length > 0 && <aside className="docs-page-outline hidden xl:block"><div className="sticky top-24 max-h-[calc(100dvh-8rem)] overflow-y-auto"><p className="mb-4 text-[10px] font-semibold uppercase tracking-[.14em] text-slate-500">On this page</p>{outline}</div></aside>}
    </div>
    <nav aria-label="Adjacent documentation guides" className="docs-adjacent grid gap-3 border-t border-white/10 pt-7 sm:grid-cols-2">{previous ? <Link to="/docs/$slug" params={{ slug: previous.slug }} aria-label={`Previous guide: ${previous.title}`} className="rounded-xl border border-white/10 p-5 transition hover:border-cyan-300/30"><span className="block text-[10px] uppercase tracking-wider text-slate-500">← Previous guide</span><span className="mt-2 block text-sm text-slate-200">{previous.title}</span></Link> : <span />}{next && <Link to="/docs/$slug" params={{ slug: next.slug }} aria-label={`Next guide: ${next.title}`} className="rounded-xl border border-white/10 p-5 transition hover:border-cyan-300/30 sm:text-right"><span className="block text-[10px] uppercase tracking-wider text-slate-500">Next guide →</span><span className="mt-2 block text-sm text-slate-200">{next.title}</span></Link>}</nav>
  </div>;
}
