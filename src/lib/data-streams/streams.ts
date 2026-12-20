import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import WebSocket from "ws";
import * as grpc from "@grpc/grpc-js";
import protobuf from "protobufjs";
import { jsonPathValue } from "../runner/api-steps";
import { pinnedTarget, checkedHeaders, evaluateValues, compareValue, pause } from "./core";
import type { StreamCheck, DataCheckResult, Observation } from "./types";

function decode(raw: string): unknown { try { return JSON.parse(raw); } catch { return raw; } }
const lookupFor = (address: string, family: number) => ((...args: unknown[]) => { const callback = args.at(-1) as (error: Error | null, address: string, family: number) => void; callback(null, address, family); }) as LookupFunction;
export async function executeStreamCheck(check: StreamCheck, signal: AbortSignal): Promise<DataCheckResult> {
  const start = Date.now(), observations: Observation[] = [], messages: unknown[] = [], events: NonNullable<DataCheckResult["events"]> = [];
  let fatal: Error | undefined, cursor = 0;
  const deadline = Date.now() + check.timeoutMs;
  const event = (type: string, message?: string) => { if (events.length < 200) events.push({ type, elapsedMs: Date.now() - start, message }); };
  const receive = (value: unknown) => {
    if (messages.length >= check.maxMessages) { fatal = new Error("Conversation exceeded its message budget."); return; }
    if (Buffer.byteLength(JSON.stringify(value) ?? "null") > 65536) { fatal = new Error("A protocol message exceeded 64 KiB."); return; }
    messages.push(value); event("receive", `Observed message ${messages.length}`);
  };
  const wait = async (test: () => boolean, timeout: number, label: string) => {
    const until = Math.min(deadline, Date.now() + timeout);
    while (!test()) { signal.throwIfAborted(); if (fatal) throw fatal; if (Date.now() >= until) throw new Error(`${label} timed out.`); await pause(20, signal); }
    if (fatal) throw fatal;
  };
  let stop: (() => void) | undefined;
  try {
    checkedHeaders(check.headers);
    if (check.kind === "websocket") {
      let socket: WebSocket | undefined, intendedClose = false, ready = false;
      const close = () => { intendedClose = true; ready = false; socket?.terminate(); socket = undefined; };
      stop = close;
      const connect = async () => {
        const pin = await pinnedTarget(check.url, ["ws:", "wss:"]);
        intendedClose = false; ready = false;
        const current = new WebSocket(pin.url, check.graphql ? "graphql-transport-ws" : undefined, { headers: check.headers, lookup: lookupFor(pin.address, pin.family), family: pin.family, maxPayload: 65536, perMessageDeflate: false, followRedirects: false, handshakeTimeout: Math.min(5000, check.timeoutMs) });
        socket = current;
        current.on("open", () => { if (socket === current) { ready = true; event("connected"); } });
        current.on("message", (data, binary) => { if (socket === current) { if (binary) { fatal = new Error("Binary WebSocket frames require an explicit protobuf gRPC scenario."); return; } const value = decode(data.toString()); if (check.graphql && value && typeof value === "object" && (value as { type?: string }).type === "ping") { current.send(JSON.stringify({ type: "pong", ...("payload" in value ? { payload: value.payload } : {}) })); event("keepalive"); return; } receive(value); } });
        current.on("error", () => { if (socket === current && !intendedClose) fatal = new Error("WebSocket transport failed."); });
        current.on("close", (code) => { if (socket === current) { ready = false; event("closed", String(code)); if (!intendedClose && code !== 1000) fatal = new Error("WebSocket closed unexpectedly."); } });
        await wait(() => ready, 5000, "WebSocket handshake");
      };
      const send = (value: unknown) => { if (!ready || socket?.readyState !== WebSocket.OPEN) throw new Error("Connect before sending a protocol message."); const body = typeof value === "string" ? value : JSON.stringify(value); if (Buffer.byteLength(body) > 65536) throw new Error("Outgoing message exceeded 64 KiB."); socket.send(body); event("send"); };
      const subscribe = async () => { if (check.graphql) {
        send({ type: "connection_init", payload: check.graphql.connectionParams || {} });
        await wait(() => messages.length > cursor, 5000, "GraphQL acknowledgement");
        const ack = messages[cursor++] as { type?: string };
        observations.push(compareValue(ack.type, "equals", "connection_ack", "graphql-ack"));
        if (ack.type !== "connection_ack") throw new Error("GraphQL transport did not acknowledge the connection.");
        send({ id: "testimprint-subscription", type: "subscribe", payload: { query: check.graphql.operation, variables: check.graphql.variables || {} } });
      } };
      await connect(); await subscribe();
      for (const action of check.actions) {
        signal.throwIfAborted(); if (fatal) throw fatal;
        if (action.type === "send") send(action.value);
        else if (action.type === "disconnect") { close(); event("disconnect"); }
        else if (action.type === "reconnect") { close(); await connect(); await subscribe(); }
        else { await wait(() => messages.length > cursor, action.timeoutMs || 5000, "Expected message"); observations.push(compareValue(jsonPathValue(messages[cursor++], action.path || "$"), action.operator || "equals", action.expected, "message", action.path)); }
      }
      if (check.graphql) send({ id: "testimprint-subscription", type: "complete" });
    } else if (check.kind === "sse") {
      if (check.actions.some((item) => item.type !== "expect")) throw new Error("SSE scenarios contain receive expectations only.");
      const pin = await pinnedTarget(check.url, ["http:", "https:"]);
      let req: http.ClientRequest | undefined, bytes = 0, text = "", sawResponse = false;
      const response = new Promise<void>((done, reject) => {
        req = (pin.url.protocol === "https:" ? https : http).request({ hostname: pin.address, family: pin.family, servername: pin.hostname, port: pin.url.port || undefined, path: pin.url.pathname + pin.url.search, method: "GET", headers: { ...check.headers, Host: pin.url.host, Accept: "text/event-stream", "Accept-Encoding": "identity" }, signal }, (incoming) => {
          sawResponse = true;
          if (incoming.statusCode !== 200 || !String(incoming.headers["content-type"]).includes("text/event-stream")) { incoming.destroy(); reject(new Error("SSE target must return HTTP 200 text/event-stream.")); return; }
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => {
            bytes += Buffer.byteLength(chunk); if (bytes > 1024 * 1024) { fatal = new Error("SSE stream exceeded 1 MiB."); req?.destroy(); return; }
            text += chunk.replace(/\r\n/g, "\n");
            let split: number;
            while ((split = text.indexOf("\n\n")) >= 0) {
              const block = text.slice(0, split); text = text.slice(split + 2); const data: string[] = []; let id: string | undefined, type = "message";
              for (const line of block.split("\n")) { if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, "")); else if (line.startsWith("id:")) id = line.slice(3).trim(); else if (line.startsWith("event:")) type = line.slice(6).trim(); }
              if (data.length) receive({ event: type, ...(id ? { id } : {}), data: decode(data.join("\n")) });
            }
          });
          incoming.on("error", () => { if (!signal.aborted) fatal ||= new Error("SSE stream failed."); }); incoming.on("end", done);
        });
        req.on("error", () => { if (!signal.aborted) fatal ||= new Error("SSE connection failed."); reject(fatal || new Error("SSE connection cancelled.")); }); req.end();
      });
      void response.catch((error: Error) => { fatal ||= error; }); stop = () => req?.destroy();
      await wait(() => sawResponse, 5000, "SSE handshake");
      for (const action of check.actions) { await wait(() => messages.length > cursor, action.timeoutMs || 5000, "Expected SSE event"); observations.push(compareValue(jsonPathValue(messages[cursor++], action.path || "$"), action.operator || "equals", action.expected, "message", action.path)); }
    } else {
      const pin = await pinnedTarget(check.url, ["http:", "https:"]);
      if (!check.proto || /\bimport\s+(?:public\s+|weak\s+)?["']/.test(check.proto)) throw new Error("Provide a self-contained protobuf definition without file imports.");
      const root = protobuf.parse(check.proto).root; root.resolveAll();
      const service = root.lookupService(check.service || ""), method = service.methods[check.method || ""];
      if (!method) throw new Error("The selected gRPC method is absent from the supplied protobuf definition.");
      method.resolve(); const requestType = method.resolvedRequestType!, responseType = method.resolvedResponseType!;
      const serialize = (value: unknown) => { const error = requestType.verify(value as Record<string, unknown>); if (error) throw new Error("gRPC request does not match its protobuf type."); return Buffer.from(requestType.encode(requestType.fromObject(value as Record<string, unknown>)).finish()); };
      const deserialize = (value: Buffer) => responseType.toObject(responseType.decode(value), { longs: String, enums: String, bytes: String, defaults: true });
      const target = `${pin.family === 6 ? `[${pin.address}]` : pin.address}:${pin.url.port || (pin.url.protocol === "https:" ? 443 : 80)}`;
      const client = new grpc.Client(target, pin.url.protocol === "https:" ? grpc.credentials.createSsl() : grpc.credentials.createInsecure(), { "grpc.ssl_target_name_override": pin.hostname, "grpc.default_authority": pin.hostname, "grpc.max_receive_message_length": 65536, "grpc.max_send_message_length": 65536 });
      stop = () => client.close();
      const metadata = new grpc.Metadata(); for (const [key, value] of Object.entries(check.headers)) { if (key.toLowerCase().endsWith("-bin")) throw new Error("Binary gRPC metadata is unsupported."); metadata.set(key.toLowerCase(), value); }
      const path = `/${service.fullName.slice(1)}/${method.name}`, options = { deadline: new Date(deadline) }, requests = check.requests || [{}];
      let call: grpc.ClientUnaryCall | grpc.ClientReadableStream<unknown> | grpc.ClientWritableStream<unknown> | grpc.ClientDuplexStream<unknown, unknown> | undefined;
      stop = () => { call?.cancel(); client.close(); };
      let ended = false;
      const callback = (error: grpc.ServiceError | null, value: unknown) => { if (error) fatal ||= new Error(`gRPC request failed (code ${error.code}).`); else receive(value); ended = true; };
      if (!method.requestStream && !method.responseStream) { if (requests.length !== 1) throw new Error("Unary gRPC requires exactly one request."); call = client.makeUnaryRequest(path, serialize, deserialize, requests[0], metadata, options, callback); }
      else if (!method.requestStream) { if (requests.length !== 1) throw new Error("Server-streaming gRPC requires one request."); const stream = client.makeServerStreamRequest(path, serialize, deserialize, requests[0], metadata, options); call = stream; stream.on("data", receive); stream.on("end", () => { ended = true; }); stream.on("error", (error: grpc.ServiceError) => { fatal ||= new Error(`gRPC stream failed (code ${error.code}).`); }); }
      else if (!method.responseStream) { const stream = client.makeClientStreamRequest(path, serialize, deserialize, metadata, options, callback); call = stream; for (const request of requests) stream.write(request); stream.end(); }
      else { const stream = client.makeBidiStreamRequest(path, serialize, deserialize, metadata, options); call = stream; stream.on("data", receive); stream.on("end", () => { ended = true; }); stream.on("error", (error: grpc.ServiceError) => { fatal ||= new Error(`gRPC stream failed (code ${error.code}).`); }); for (const request of requests) stream.write(request); stream.end(); }
      for (const action of check.actions) { if (action.type !== "expect") throw new Error("gRPC request frames are supplied in requests; actions contain ordered receive expectations."); await wait(() => messages.length > cursor, action.timeoutMs || 5000, "Expected gRPC message"); observations.push(compareValue(jsonPathValue(messages[cursor++], action.path || "$"), action.operator || "equals", action.expected, "message", action.path)); }
      await wait(() => ended, check.timeoutMs, "gRPC completion");
    }
    signal.throwIfAborted(); if (fatal) throw fatal;
    observations.push(...evaluateValues(check.assertions, { messages }));
    if (!observations.length) throw new Error("A conversation must contain at least one observed assertion.");
    return { status: observations.every((item) => item.passed) ? "passed" : "failed", observations, attempts: 1, messageCount: messages.length, durationMs: Date.now() - start, events };
  } finally { stop?.(); }
}
