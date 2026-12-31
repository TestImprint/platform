import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { platformSource } from "@/lib/platform-source";
import BrandLogo from "./BrandLogo";
import { useTheme } from "./ThemeProvider";
import Icon from "./navbar/Icon";
import { AuthIcon } from "./AuthControls";
import "./auth.css";

export default function AuthPanel({ title, subtitle, children }: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  const { resolved, toggle } = useTheme();
  const switchTheme = resolved === "light" ? "Switch to dark mode" : "Switch to light mode";

  return (
    <main className="auth-page" data-theme={resolved}>
      <aside className="auth-brand" aria-label="TestImprint">
        <BrandLogo className="auth-logo" />
        <div className="auth-art" aria-hidden="true" />
        <div className="auth-intro">
          <p className="auth-tagline">Every test.<br /><span>One clear view.</span></p>
          <p>Plan manual tests, automate browser checks, and review results in one workspace.</p>
        </div>
      </aside>
      <div className="auth-content">
        <header className="auth-header">
          <BrandLogo surface={resolved} className="auth-mobile-logo" />
          <Link to="/docs" target="_blank" rel="noreferrer" className="auth-docs">
            <Icon name="doc" />
            <span className="auth-docs-long">Documentation</span>
            <span className="auth-docs-short">Docs</span>
            <AuthIcon name="outward" />
          </Link>
          <button type="button" onClick={toggle} className="auth-theme" aria-label={switchTheme} title={switchTheme}>
            <AuthIcon name={resolved === "light" ? "moon" : "sun"} />
          </button>
        </header>
        <section className="auth-panel" aria-labelledby="auth-title">
          <h1 id="auth-title">{title}</h1>
          <p className="auth-subtitle">{subtitle}</p>
          {children}
          <p className="auth-legal">
            <a href={platformSource} target="_blank" rel="noreferrer">TestImprint source code</a>
            <span aria-hidden="true"> · </span>
            <a href="/license.txt" target="_blank" rel="noreferrer">AGPL-3.0-only</a>
          </p>
        </section>
      </div>
    </main>
  );
}
