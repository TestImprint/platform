import { previousNamespace } from "./product-namespace";

export function productMaskSelector(): string {
  const previous = previousNamespace();
  return previous ? `[data-testimprint-mask],[data-${previous}-mask]` : "[data-testimprint-mask]";
}
