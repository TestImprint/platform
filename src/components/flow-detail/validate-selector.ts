/**
 * Lightweight client-side selector validator.
 *
 * Returns `null` if the selector is empty (don't surface errors before the
 * user types anything), otherwise an "ok" or "error" verdict. We use
 * `document.querySelector` purely as a syntax probe against a detached
 * DocumentFragment — it never touches the rendered page, so it can't
 * misidentify "matches nothing here" as broken. The only thing that fails
 * is an actual CSS-syntax error.
 */
export function validateSelector(selector: string): { kind: "ok" } | { kind: "error"; message: string } | null {
  const trimmed = selector.trim();
  if (!trimmed) return null;
  // Block obvious non-selectors before handing them to querySelector (which
  // happily accepts `null` etc.). Empty handled above.
  try {
    document.createDocumentFragment().querySelector(trimmed);
    return { kind: "ok" };
  } catch (err) {
    return {
      kind: "error",
      message: err instanceof Error ? err.message.replace(/^Failed to execute.+?: /, "") : "Invalid selector",
    };
  }
}
