import { z } from "zod";

const name = z.string().trim().min(1).max(150);
const scalar = z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()]);
export const pairwiseSchema = z.object({ name, factors: z.array(z.object({ name: z.string().regex(/^[A-Za-z][\w.-]{0,63}$/), values: z.array(scalar).min(2).max(10) }).strict()).min(2).max(12), exclusions: z.array(z.record(z.string(), scalar)).max(100).default([]), maxRows: z.number().int().min(1).max(500).default(200) }).strict();
export type PairwiseInput = z.infer<typeof pairwiseSchema>;
export const coverageSchema = z.object({ name, format: z.enum(["lcov", "jacoco", "clover"]), content: z.string().min(1).max(5 * 1024 * 1024), minimumLinePercent: z.number().min(0).max(100).default(80), mappings: z.array(z.object({ file: z.string().min(1).max(1000), testCaseIds: z.array(z.string()).max(100).default([]), requirementIds: z.array(z.string()).max(100).default([]), startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional() }).strict()).max(500).default([]) }).strict();
export const mutationImportSchema = z.object({ name, format: z.enum(["stryker", "pest"]), report: z.unknown(), minimumScore: z.number().min(0).max(100).default(80) }).strict();
const headers = z.record(z.string(), z.string().max(4000)).refine(v => Object.keys(v).length <= 30);
const variables = z.record(z.string().regex(/^[A-Za-z][\w.-]{0,63}$/), z.string().max(4000)).refine(v => Object.keys(v).length <= 50);
const target = z.string().url().max(2000);
const verification = z.object({ url: target, expectedStatus: z.number().int().min(100).max(599).default(200), jsonPath: z.string().max(200).optional(), equals: scalar.optional() }).strict();
const adapter = z.object({ url: target, method: z.enum(["POST", "PUT", "DELETE"]), headers: headers.default({}), body: z.string().max(32768).default("{}") }).strict();
export const fuzzSchema = z.object({ contractId: z.string().min(1), path: z.string().min(1).max(1000), method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]), targetUrl: target, headers: headers.default({}), variables: variables.default({}), seed: z.number().int().min(0).max(4294967295).default(42), cases: z.number().int().min(2).max(100).default(30), shrinkSteps: z.number().int().min(0).max(30).default(15), allowWrites: z.boolean().default(false) }).strict();
export const localizationSchema = z.object({ url: target, locales: z.array(z.string().min(2).max(40)).min(1).max(10), timezoneId: z.string().max(100).default("UTC"), width: z.number().int().min(240).max(1920).default(390), height: z.number().int().min(240).max(1080).default(844), requiredDirection: z.enum(["auto", "ltr", "rtl"]).default("auto"), untranslated: z.array(z.string().min(1).max(200)).max(50).default([]), formats: z.array(z.object({ selector: z.string().min(1).max(500), kind: z.enum(["date", "currency", "number"]), value: z.union([z.string().max(200), z.number().finite()]), currency: z.string().regex(/^[A-Z]{3}$/).optional() }).strict()).max(30).default([]) }).strict();
export const upgradeSchema = z.object({ targetUrl: target, versions: z.array(z.object({ label: name, apply: adapter, verify: verification }).strict()).min(2).max(10), rollback: z.object({ apply: adapter, verify: verification }).strict(), alwaysRollback: z.boolean().default(true), authorized: z.literal(true) }).strict();
export const mutationFixtureSchema = z.object({ fixture: z.enum(["clamp", "discount"]), tests: z.array(z.object({ input: z.array(z.number().finite()).min(1).max(3), expected: z.number().finite() }).strict()).min(1).max(100), minimumScore: z.number().min(0).max(100).default(80) }).strict();
export const mutationAdapterSchema = z.object({ engine: z.enum(["pest", "stryker"]), project: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), minimumScore: z.number().min(0).max(100).default(80) }).strict();
export const zapSchema = z.object({ targetUrl: target, maximumRisk: z.number().int().min(0).max(3).default(1), authorized: z.literal(true) }).strict();
export const zapActiveSchema = zapSchema.extend({ activeAuthorized: z.literal(true) }).strict();
export const networkScanSchema = z.object({ targetId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), authorized: z.literal(true) }).strict();
export const zapImportSchema = zapSchema.omit({ targetUrl: true, authorized: true }).extend({ name, report: z.unknown() }).strict();
export const jobSchema = z.object({ name, kind: z.enum(["fuzz", "mutation-fixture", "mutation-adapter", "localization", "upgrade", "zap", "zap-active", "network-scan"]), input: z.unknown() }).strict();
export type QualityJobKind = z.infer<typeof jobSchema>["kind"];
export type Gate = { status: "passed" | "failed" | "unavailable"; passed: boolean; reasons: string[] };
export function gate(passed: boolean, ...reasons: string[]): Gate { return { status: passed ? "passed" : "failed", passed, reasons }; }
export const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
