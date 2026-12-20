// src/lib/snapshots/captureSnapshot.ts
import type { TrimmedSnapshot } from "../assertions/types";
import {
  MAX_HEADINGS,
  MAX_LANDMARKS,
  MAX_SNAPSHOT_BYTES,
  MAX_VISIBLE_TEXT_CHARS,
} from "../assertions/types";

const LANDMARK_TAGS = ["button", "a", "label", "input", "select", "textarea"];

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

export function captureTrimmedSnapshot(): TrimmedSnapshot {
  const doc = document;
  const visibleText = truncate(
    collapseWhitespace(doc.body?.innerText || doc.body?.textContent || ""),
    MAX_VISIBLE_TEXT_CHARS
  );

  const headings: string[] = [];
  doc.querySelectorAll("h1, h2, h3").forEach((el) => {
    if (headings.length >= MAX_HEADINGS) return;
    const text = collapseWhitespace((el as HTMLElement).innerText || el.textContent || "");
    if (text) headings.push(text);
  });

  const landmarks: TrimmedSnapshot["landmarks"] = [];
  const seen = new Set<string>();

  for (const tag of LANDMARK_TAGS) {
    if (landmarks.length >= MAX_LANDMARKS) break;
    doc.querySelectorAll(tag).forEach((el) => {
      if (landmarks.length >= MAX_LANDMARKS) return;
      const text = collapseWhitespace((el as HTMLElement).innerText || el.textContent || "");
      if (!text) return;
      const role = el.getAttribute("role") ?? undefined;
      const key = `${tag}|${text}|${role ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      landmarks.push({ tag, text, ...(role ? { role } : {}) });
    });
  }

  doc.querySelectorAll("[role]").forEach((el) => {
    if (landmarks.length >= MAX_LANDMARKS) return;
    const role = el.getAttribute("role")!;
    const tag = el.tagName.toLowerCase();
    const text = collapseWhitespace((el as HTMLElement).innerText || el.textContent || "");
    if (!text) return;
    const key = `${tag}|${text}|${role}`;
    if (seen.has(key)) return;
    seen.add(key);
    landmarks.push({ tag, text, role });
  });

  let snap: TrimmedSnapshot = {
    url: window.location.href,
    title: doc.title,
    visibleText,
    headings,
    landmarks,
  };

  let serialized = JSON.stringify(snap);
  if (serialized.length > MAX_SNAPSHOT_BYTES) {
    const overflow = serialized.length - MAX_SNAPSHOT_BYTES;
    const newLen = Math.max(0, snap.visibleText.length - overflow - 16);
    snap = { ...snap, visibleText: truncate(snap.visibleText, newLen) };
    serialized = JSON.stringify(snap);
    if (serialized.length > MAX_SNAPSHOT_BYTES) {
      snap = { ...snap, landmarks: snap.landmarks.slice(0, Math.max(0, snap.landmarks.length - 10)) };
    }
  }

  return snap;
}
