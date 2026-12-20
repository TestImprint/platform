import type { ReactNode } from "react";
import { QUEUE_ROW_LIMIT, type QueueState } from "../dashboard-home";

const icons = {
  failures: "M12 3 2 21h20L12 3Zm0 6v5m0 3v.3",
  reviews: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  releases: "M5 21V4m0 1c6-6 9 5 15-1v11c-6 6-9-5-15 1",
  active: "M2 12h5l3-8 4 16 3-8h5",
};

type Props = {
  kind: keyof typeof icons;
  title: string;
  link: ReactNode;
  state: QueueState;
  count: number;
  empty: string;
  more?: boolean;
  children: ReactNode;
};

export default function Queue({ kind, title, link, state, count, empty, more, children }: Props) {
  const name = title.toLowerCase();
  return (
    <section className="db-queue" data-kind={kind} aria-label={title}>
      <header>
        <svg
          aria-hidden="true"
          width="17"
          height="17"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={icons[kind]} />
        </svg>
        <h3>{title}</h3>
        {state.loading ? (
          <span role="status">Checking…</span>
        ) : (
          !state.unavailable &&
          (count > 0 ? (
            <span className="db-count">
              {count}
              {more ? "+" : ""}
            </span>
          ) : (
            <span className="db-quiet">{empty}</span>
          ))
        )}
        {link}
      </header>
      {state.unavailable && (
        <p role="alert" className="db-error">
          {state.partial
            ? "Some " + name + " could not be refreshed. Showing the available data."
            : "The " + name + " queue is unavailable. Refresh to retry or open its full view."}
        </p>
      )}
      {count > 0 && <ul>{children}</ul>}
      {count > QUEUE_ROW_LIMIT && (
        <p className="db-more">
          Showing {QUEUE_ROW_LIMIT} of {count}
          {more ? "+" : ""}
        </p>
      )}
    </section>
  );
}
