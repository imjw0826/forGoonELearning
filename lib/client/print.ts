/**
 * Prints the rendered note through a hidden iframe so the browser's "PDF로 저장" keeps headings,
 * tables and KaTeX math. The page's own stylesheets are copied in, then print styles trim the chrome.
 */
export function printAsPdf(html: string, title: string): boolean {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return false;
  }
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((n) => n.outerHTML).join("\n");
  const safeTitle = title.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] ?? c);
  doc.open();
  doc.write(`<!doctype html><html lang="ko" class="${document.documentElement.className.replace(/\bdark\b/g, "")}"><head><meta charset="utf-8"><title>${safeTitle}</title><base href="${location.origin}/">${styles}
<style>
  @page { size: A4; margin: 16mm 14mm; }
  html, body { background: #fff !important; color: #0a0a0a !important; }
  body { margin: 0; }
  .print-note { max-width: none; font-size: 11pt; }
  .print-note h1, .print-note h2, .print-note h3 { break-after: avoid; }
  .print-note table, .print-note pre, .print-note blockquote, .print-note .katex-display { break-inside: avoid; }
  .print-note a { color: inherit; text-decoration: none; }
</style></head><body><article class="note-body prose max-w-none print-note">${html}</article></body></html>`);
  doc.close();
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener("afterprint", cleanup, { once: true });
  const go = () => {
    win.focus();
    win.print();
    // Some browsers never fire afterprint for iframes.
    setTimeout(() => frame.isConnected && frame.remove(), 60_000);
  };
  // Wait for copied stylesheets and fonts so KaTeX is laid out before printing.
  const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
  const ready = fonts?.ready ?? Promise.resolve();
  if (doc.readyState === "complete") void ready.then(go);
  else win.addEventListener("load", () => void ready.then(go), { once: true });
  return true;
}
