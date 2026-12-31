window.addEventListener("load", async () => {
  let spec;
  try {
    const response = await fetch("/api/openapi.json");
    if (!response.ok) throw new Error("OpenAPI definition unavailable");
    spec = await response.json();
  } catch {
    const container = document.getElementById("swagger-ui");
    container.setAttribute("role", "alert");
    container.textContent = "Could not load the API definition. Reload the page to retry.";
    return;
  }
  const bundle = window.SwaggerUIBundle;
  window.ui = bundle({
    // Only the interactive copy should replace the example servers.
    spec: { ...spec, servers: [{ url: window.location.origin }] },
    dom_id: "#swagger-ui",
    deepLinking: true,
    tryItOutEnabled: true,
    // Send the session cookie alongside try-it-out requests so authenticated
    // endpoints work without needing to paste an API key.
    requestInterceptor: (req) => {
      req.credentials = "include";
      return req;
    },
    presets: [
      bundle.presets.apis,
      window.SwaggerUIStandalonePreset,
    ],
    // BaseLayout omits the duplicate topbar from the standalone preset.
    layout: "BaseLayout",
    defaultModelsExpandDepth: 1,
    docExpansion: "none",
  });
});
