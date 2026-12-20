import { productMaskSelector } from "../product-mask";

export const privateElements = `input[type="password"],[data-private],[data-sensitive],${productMaskSelector()},[autocomplete="one-time-code"],[autocomplete^="cc-"],[autocomplete$="password"],.rr-block,.rr-mask`;

/** Self-contained browser function shared by recorded actions and live picks. */
export function recorderSelector(node: Element, mask: string): string {
  const path: string[] = [];
  for (let current: Element | null = node; current && path.length < 64; current = current.parentElement) {
    const tag = CSS.escape(current.localName);
    if (current === document.body) return ["body", ...path].join(" > ");
    if (current.id && current.id.length <= 256 && mask !== "*") {
      const id = "#" + CSS.escape(current.id);
      if (document.querySelectorAll(id).length === 1) return [id, ...path].join(" > ");
    }
    // Avoid embedding private labels or input values in the suggested CSS.
    if (!current.closest(mask) && !current.querySelector(mask)) {
      for (const key of ["data-testid", "data-test", "aria-label", "name"]) {
        const value = current.getAttribute(key);
        if (!value || value.length > 256) continue;
        const selector = tag + "[" + key + '="' + CSS.escape(value) + '"]';
        if (document.querySelectorAll(selector).length === 1) return [selector, ...path].join(" > ");
      }
    }
    if (!current.parentElement) return [tag, ...path].join(" > ");
    let index = 1;
    for (let prev = current.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev.tagName === current.tagName) index++;
    }
    path.unshift(tag + ":nth-of-type(" + index + ")");
  }
  return "";
}

/** Only static source is injected. Selector strings and page text are always data. */
export const CLOUD_CONTEXT_RECORDER_SCRIPT = String.raw`(() => {
if(window.__testimprintContextRecorderDocument===document)return;window.__testimprintContextRecorderDocument=document;
const selectorFor = (${recorderSelector.toString()});
const mask = ${JSON.stringify(privateElements)};
const send = (action, node, value) => {
  if (!window.__testimprint_send_step) return;
  const sensitive = Boolean(node.closest(mask) || node.querySelector(mask));
  window.__testimprint_send_step({
    action, selector: selectorFor(node, mask),
    ...(value === undefined ? {} : { value: sensitive ? '{{PASSWORD}}' : value }),
    ...(sensitive ? { sensitive: true } : {}),
    tag_name: node.tagName.toLowerCase(),
    text_content: sensitive ? '' : (node.getAttribute('aria-label') || node.innerText || '').slice(0, 60),
    timestamp: Date.now(), url: location.href, source: 'cloud'
  });
};
document.addEventListener('click',event=>{if(!event.isTrusted||!(event.target instanceof Element))return;const node=event.target;if(node.tagName==='SELECT'||['OPTION'].includes(node.tagName))return;send('click',node,['checkbox','radio'].includes(node.type)?(node.checked?'checked':'unchecked'):undefined);},true);
document.addEventListener('change',event=>{if(!event.isTrusted||!(event.target instanceof Element))return;const node=event.target;if(!['INPUT','TEXTAREA','SELECT'].includes(node.tagName)||['checkbox','radio','file'].includes(node.type))return;send(node.tagName==='SELECT'?'select':'input',node,node.value);},true);
})();`;
