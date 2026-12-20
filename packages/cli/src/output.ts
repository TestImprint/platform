import { stderr, stdout } from "node:process";

const isTTY = stdout.isTTY === true;

const C = {
  reset: "\x1b[0m",
  dim: isTTY ? "\x1b[2m" : "",
  bold: isTTY ? "\x1b[1m" : "",
  red: isTTY ? "\x1b[31m" : "",
  green: isTTY ? "\x1b[32m" : "",
  yellow: isTTY ? "\x1b[33m" : "",
  cyan: isTTY ? "\x1b[36m" : "",
};

const RESET = isTTY ? "\x1b[0m" : "";

export function info(msg: string): void {
  stdout.write(msg + "\n");
}

export function success(msg: string): void {
  stdout.write(C.green + msg + RESET + "\n");
}

export function warn(msg: string): void {
  stderr.write(C.yellow + msg + RESET + "\n");
}

export function error(msg: string): void {
  stderr.write(C.red + msg + RESET + "\n");
}

export function dim(text: string): string {
  return C.dim + text + RESET;
}

export function bold(text: string): string {
  return C.bold + text + RESET;
}

export function statusColor(status: string): string {
  if (status === "passed") return C.green + status + RESET;
  if (status === "failed" || status === "error") return C.red + status + RESET;
  if (status === "running" || status === "pending") return C.yellow + status + RESET;
  return status;
}

/**
 * Render an array of records as a left-aligned text table. Use it for list
 * commands; CI-friendly because it's plain ASCII.
 */
export function table<T extends Record<string, string | number | null | undefined>>(
  rows: T[],
  columns: { key: keyof T; label: string }[],
): string {
  if (rows.length === 0) return "(no rows)";
  const widths = columns.map((col) => {
    const headerLen = col.label.length;
    const cellLen = rows.reduce((max, row) => {
      const cell = row[col.key];
      const text = cell == null ? "" : String(cell);
      return Math.max(max, text.length);
    }, 0);
    return Math.max(headerLen, cellLen);
  });

  const header = columns
    .map((col, i) => bold(col.label.padEnd(widths[i])))
    .join("  ");
  const separator = columns
    .map((_, i) => "─".repeat(widths[i]))
    .join("  ");
  const body = rows
    .map((row) =>
      columns
        .map((col, i) => {
          const cell = row[col.key];
          const text = cell == null ? "" : String(cell);
          return text.padEnd(widths[i]);
        })
        .join("  "),
    )
    .join("\n");

  return `${header}\n${separator}\n${body}`;
}
