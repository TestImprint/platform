window.addEventListener("load", () => {
  const bundle = window.SwaggerUIBundle;
  window.ui = bundle({
    url: "/api/openapi.json",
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
