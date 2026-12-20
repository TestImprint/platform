import { useMemo, useState } from "react";
import { Link, Outlet, useParams } from "@tanstack/react-router";
import { DOC_SECTIONS, listDocs, searchDocs } from "@/lib/docs";
import BrandLogo from "./BrandLogo";

export default function DocsLayout() {
  const params = useParams({ strict: false }) as { slug?: string };
  const activeSlug = params.slug;
  const [search, setSearch] = useState(""), [mobileOpen, setMobileOpen] = useState(false);
  const allDocs = useMemo(() => listDocs(), []);
  const results = useMemo(() => search.trim() ? searchDocs(search) : null, [search]);
  const closeNavigation = () => { setMobileOpen(false); setSearch(""); };
  return <div className="docs-shell dark min-h-screen bg-obsidian text-slate-200 selection:bg-cyan-500/30">
    <div className="page-noise" />
    <a href="#documentation-main" className="sr-only z-50 rounded-lg bg-cyan-300 px-4 py-3 text-slate-950 focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to documentation</a>
    <header className="docs-header sticky top-0 z-30 border-b border-white/[.08] bg-obsidian/95 backdrop-blur-xl">
      <div className="mx-auto flex min-h-16 max-w-[1480px] items-center justify-between gap-4 px-5 sm:px-8">
        <Link to="/docs" onClick={closeNavigation} className="flex min-w-0 items-center gap-3" aria-label="TestImprint documentation home">
          <BrandLogo className="h-6 sm:h-8" />
          <span className="hidden border-l border-white/15 pl-3 text-sm text-slate-400 min-[400px]:inline sm:text-base">Docs</span>
        </Link>
        <Link to="/dashboard" className="shrink-0 rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 transition hover:border-cyan-300/30 hover:text-white">Open application <span aria-hidden="true">↗</span></Link>
      </div>
    </header>
    <div className="mx-auto grid max-w-[1480px] min-w-0 gap-8 px-5 py-6 sm:px-8 sm:py-9 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-12">
      <aside className="docs-guide-sidebar min-w-0 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto lg:pr-3">
        <label htmlFor="documentation-search" className="mb-2 block text-[10px] font-semibold uppercase tracking-[.15em] text-slate-500">Search documentation</label>
        <div className="relative"><span aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 text-slate-500">⌕</span><input id="documentation-search" type="search" maxLength={120} placeholder="Try iPhone, reports, failures…" value={search} onChange={(event) => { setSearch(event.target.value); setMobileOpen(true); }} className="w-full rounded-lg border border-white/10 bg-white/[.025] py-2.5 pl-8 pr-3 text-xs text-white outline-none placeholder:text-slate-600 focus:border-cyan-400/50" /></div>
        <button type="button" aria-expanded={mobileOpen} aria-controls="documentation-navigation" onClick={() => setMobileOpen((value) => !value)} className="mt-3 flex w-full items-center justify-between rounded-lg border border-white/10 px-3 py-2.5 text-xs text-slate-300 lg:hidden">Browse guides <span aria-hidden="true">{mobileOpen ? "−" : "+"}</span></button>
        <div id="documentation-navigation" className={`${mobileOpen ? "block" : "hidden"} mt-5 max-h-[55dvh] overflow-y-auto rounded-lg border border-white/10 p-3 lg:block lg:max-h-none lg:overflow-visible lg:border-0 lg:p-0`}>
          {results ? <nav aria-label="Documentation search results"><p role="status" className="mb-3 text-xs text-slate-500">{results.length} guide{results.length === 1 ? "" : "s"} found</p>{results.length ? <ul className="space-y-1">{results.map((doc) => <li key={doc.slug}><GuideLink slug={doc.slug} active={activeSlug === doc.slug} onNavigate={closeNavigation}><span className="block">{doc.title}</span><span className="mt-1 block text-[10px] font-normal text-slate-500">{doc.section}{doc.description ? ` · ${doc.description}` : ""}</span></GuideLink></li>)}</ul> : <div className="space-y-3 py-3"><p className="text-sm text-slate-400">No matching guides.</p><p className="text-xs leading-6 text-slate-500">Try a feature name such as “devices”, “snapshots” or “Pest”.</p><button className="text-xs text-cyan-300" onClick={() => setSearch("")}>Clear search</button></div>}</nav> : <nav aria-label="Documentation guides"><Link to="/docs" onClick={closeNavigation} aria-current={activeSlug ? undefined : "page"} className={`mb-6 block rounded-lg px-3 py-2 text-sm ${!activeSlug ? "bg-cyan-400/10 text-cyan-300" : "text-slate-300 hover:bg-white/5"}`}>Documentation home</Link><div className="space-y-7">{DOC_SECTIONS.map((section) => <section key={section.label}><h2 className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[.15em] text-slate-500">{section.label}</h2><ul className="space-y-0.5">{section.pages.map((page) => <li key={page.slug}><GuideLink slug={page.slug} active={activeSlug === page.slug} onNavigate={closeNavigation}>{page.title}</GuideLink></li>)}</ul></section>)}</div><p className="mt-8 px-3 text-[10px] text-slate-600">{allDocs.length} guides · Available without signing in</p></nav>}
        </div>
      </aside>
      <main id="documentation-main" tabIndex={-1} className="min-w-0 outline-none"><Outlet /></main>
    </div>
  </div>;
}
function GuideLink({ slug, active, onNavigate, children }: { slug: string; active: boolean; onNavigate: () => void; children: React.ReactNode }) {
  return <Link to="/docs/$slug" params={{ slug }} onClick={onNavigate} aria-current={active ? "page" : undefined} className={`block rounded-lg px-3 py-2 text-[13px] leading-5 transition ${active ? "bg-cyan-400/10 text-cyan-300" : "text-slate-400 hover:bg-white/[.04] hover:text-white"}`}>{children}</Link>;
}
