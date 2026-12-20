import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { Card } from "@/lib/team-studio";
import { fetchJson } from "@/lib/fetch-json";
import { Summary } from "@/components/studio/shared";
export const Route = createFileRoute("/brief")({ component: Brief });
function Brief() {
  const [card, setCard] = useState<Card | null>(),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const [id, token] = window.location.hash.slice(1).split(".");
    fetchJson<Card>("/api/briefs/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, token }),
      credentials: "omit",
    })
      .then((value) => {
        if (active) setCard(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-16 text-sm text-slate-300">
      <h1 className="text-xl font-semibold text-white">
        TestImprint · Release snapshot
      </h1>
      {failed ? (
        <p role="alert">This link has expired, was revoked or is invalid.</p>
      ) : card ? (
        <Summary card={card} />
      ) : (
        <p>Loading release…</p>
      )}
    </main>
  );
}
