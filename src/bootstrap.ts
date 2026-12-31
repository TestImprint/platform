import { z } from "zod";

// Apply this before app modules construct schemas or run Zod's JIT probe.
// Strict CSP blocks generated JavaScript, so use Zod's interpreter path.
z.config({ jitless: true });

void import("./main");
