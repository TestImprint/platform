import type { ReactNode } from "react";
import { platformSource } from "@/lib/platform-source";
import BrandLogo from "./BrandLogo";

export default function AuthPanel({ title, subtitle, children }: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <main className="dark relative flex min-h-dvh items-center justify-center overflow-clip bg-obsidian px-4 py-8 text-slate-200 selection:bg-cyan-500/30">
      <div className="page-noise" />
      <div className="hero-orb top-[-10rem] left-[-10rem]" style={{ background: "radial-gradient(circle, rgba(6,182,212,0.15) 0%, transparent 60%)" }} />
      <div className="hero-orb bottom-[-10rem] right-[-10rem]" style={{ background: "radial-gradient(circle, rgba(139,92,246,0.15) 0%, transparent 60%)" }} />
      <div className="panel relative w-full max-w-md p-6 sm:p-8">
        <BrandLogo className="mx-auto mb-5 h-9 sm:h-10" />
        <h1 className="font-display mb-2 text-center text-3xl font-bold tracking-tight text-white">
          {title}
        </h1>
        <p className="break-words text-center text-sm text-slate-400">{subtitle}</p>
        {children}
        <div className="mt-5 text-center text-xs text-slate-400">
          <a className="underline underline-offset-4 hover:text-white" href={platformSource} target="_blank" rel="noreferrer">
            TestImprint source code
          </a>
          <span aria-hidden="true"> · </span>
          <a className="underline underline-offset-4 hover:text-white" href="/license.txt" target="_blank" rel="noreferrer">
            AGPL-3.0-only
          </a>
        </div>
      </div>
    </main>
  );
}
