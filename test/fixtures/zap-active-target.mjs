import { createServer } from "node:http";

const escapeHtml = value => value.replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const target = createServer((request, response) => {
  const url = new URL(request.url, "http://fixture:8080");
  console.log(`TARGET_REQUEST ${url.pathname}`);
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  if (url.pathname === "/vulnerable") {
    response.end(`<!doctype html><title>Vulnerable fixture</title><p>${url.searchParams.get("q") ?? ""}</p>`);
  } else if (url.pathname === "/safe") {
    response.end(`<!doctype html><title>Escaped fixture</title><p>${escapeHtml(url.searchParams.get("q") ?? "")}</p>`);
  } else {
    response.end(`<!doctype html><title>Owned scanner fixture</title>
      <a href="/vulnerable?q=seed">Vulnerable parameter</a>
      <a href="/safe?q=seed">Escaped parameter</a>
      <a href="http://fixture:8081/trap">Off-origin trap</a>`);
  }
});
const trap = createServer((_request, response) => {
  console.log("OFF_ORIGIN_REQUEST");
  response.writeHead(200, { "Content-Type": "text/plain" });
  response.end("trap");
});

target.listen(8080, "0.0.0.0", () => console.log("TARGET_READY"));
trap.listen(8081, "0.0.0.0", () => console.log("TRAP_READY"));
