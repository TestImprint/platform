import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { NodeSDK } from "@opentelemetry/sdk-node";

let sdk: NodeSDK | null = null;

export function initializeTelemetry(): void {
  if (sdk || !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, "");
  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME || "testimprint",
    traceExporter: new OTLPTraceExporter({
      url: process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || `${endpoint}/v1/traces`,
      ...(process.env.OTEL_EXPORTER_OTLP_HEADERS
        ? {
            headers: Object.fromEntries(
              process.env.OTEL_EXPORTER_OTLP_HEADERS.split(",").map((entry) => {
                const [key, ...value] = entry.split("=");
                return [key.trim(), value.join("=").trim()];
              }),
            ),
          }
        : {}),
    }),
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
        "@opentelemetry/instrumentation-http": {
          // Capability URLs are credentials. Keep them out of trace exporters,
          // including the HTTP spans created before application middleware runs.
          ignoreIncomingRequestHook: (request) => /\/(?:api\/team-lab\/)?companion\/[^/?]+|[?&](?:claimToken|token)=/i.test(request.url || ""),
        },
      }),
    ],
  });
  sdk.start();
  console.log("[telemetry] OpenTelemetry tracing enabled");
}

export async function shutdownTelemetry(): Promise<void> {
  if (!sdk) return;
  const current = sdk;
  sdk = null;
  await current.shutdown();
}
