import { z } from "zod";

export const MAX_ADDON_BYTES = 16 * 1024;

// Only test hooks can be read for suggestions. Never allow an arbitrary CSS
// expression, page property or credential-bearing attribute such as "value".
const testHook = z.string().max(48).regex(
  /^data-(?:qa|cy|test|testid|e2e|automation|pw|qaid|testautomationid|automationid)(?:-[a-z0-9]+)*$/,
  "Use a lowercase test attribute such as data-qa, data-cy or data-testid.",
);

export const recorderRulesSchema = z.strictObject({
  preferredAttributes: z.array(testHook).min(1).max(8).refine(
    keys => new Set(keys).size === keys.length, "Each attribute must be unique.",
  ),
  warnOnPositionalSelectors: z.boolean(),
  warnOnMultipleMatches: z.boolean(),
});

// The host owns all behavior. New capabilities need explicit schemas and
// handlers. Unknown fields in uploaded definitions must never be executed.
const metadata = {
  formatVersion: z.literal(1),
  id: z.string().min(3).max(80).regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, "Use a lowercase add-on ID such as qa-team.checkout."),
  version: z.string().regex(/^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/, "Use a version such as 1.0.0."),
  name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()+-]*$/u, "Use a short, plain-text add-on name."),
};

const selectorManifest = z.strictObject({
  ...metadata,
  capabilities: z.tuple([z.literal("recorder.suggestSelector")]),
  recorder: recorderRulesSchema,
});

const repeatManifest = z.strictObject({
  ...metadata,
  capabilities: z.tuple([z.literal("recorder.repeatClicks")]),
  repeatClicks: z.strictObject({
    windowMs: z.number().int("Use a whole number of milliseconds.")
      .min(100, "Use a window of at least 100 ms.").max(5000, "Use a window of at most 5000 ms."),
  }),
});

const navigationManifest = z.strictObject({
  ...metadata,
  capabilities: z.tuple([z.literal("recorder.navigationWatch")]),
  navigationWatch: z.strictObject({
    warnOnHttp: z.boolean(),
    warnOnHostChange: z.boolean(),
  }).refine(rules => rules.warnOnHttp || rules.warnOnHostChange, "Enable at least one navigation warning."),
});

const assertionManifest = z.strictObject({
  ...metadata,
  capabilities: z.tuple([z.literal("recorder.assertionCoach")]),
  assertionCoach: z.strictObject({ checkAfterLastAction: z.boolean() }),
});

const variants = [selectorManifest, repeatManifest, navigationManifest, assertionManifest] as const;
export const addonManifestSchema = z.union(variants, {
  // Preserve the relevant field error when several union branches fail.
  error: issue => {
    const input = issue.input;
    if (input && typeof input === "object" && "capabilities" in input) {
      const index = variants.findIndex(schema => schema.shape.capabilities.safeParse(input.capabilities).success);
      const problem = issue.errors[index]?.[0];
      if (problem) return [problem.path.join("."), problem.message].filter(Boolean).join(" — ");
    }
    return "Choose exactly one supported recorder capability.";
  },
});
export type RecorderRules = z.infer<typeof recorderRulesSchema>;
export type ReviewRules = {
  repeatClicks?: z.infer<typeof repeatManifest>["repeatClicks"];
  navigationWatch?: z.infer<typeof navigationManifest>["navigationWatch"];
  assertionCoach?: z.infer<typeof assertionManifest>["assertionCoach"];
};
export type AddonManifest = z.infer<typeof addonManifestSchema>;
export type InstalledAddon = {
  manifest: AddonManifest;
  enabled: boolean;
  previousVersion: string | null;
  updatedAt: string;
};

export function reviewRulesFromAddons(addons: readonly Pick<InstalledAddon, "manifest" | "enabled">[]): ReviewRules {
  const rules: ReviewRules = {};
  for (const { enabled, manifest } of addons) {
    if (!enabled) continue;
    if ("repeatClicks" in manifest) rules.repeatClicks = manifest.repeatClicks;
    else if ("navigationWatch" in manifest) rules.navigationWatch = manifest.navigationWatch;
    else if ("assertionCoach" in manifest) rules.assertionCoach = manifest.assertionCoach;
  }
  return rules;
}

export const selectorAdvisor: z.infer<typeof selectorManifest> = {
  formatVersion: 1,
  id: "testimprint.selector-advisor",
  version: "1.0.0",
  name: "Selector Advisor",
  capabilities: ["recorder.suggestSelector"],
  recorder: {
    preferredAttributes: ["data-qa", "data-cy", "data-testid"],
    warnOnPositionalSelectors: true,
    warnOnMultipleMatches: true,
  },
};

export const repeatClickDetector: z.infer<typeof repeatManifest> = {
  formatVersion: 1,
  id: "testimprint.repeat-click-detector",
  version: "1.0.0",
  name: "Repeat Click Detector",
  capabilities: ["recorder.repeatClicks"],
  repeatClicks: { windowMs: 1000 },
};

export const navigationWatch: z.infer<typeof navigationManifest> = {
  formatVersion: 1,
  id: "testimprint.navigation-watch",
  version: "1.0.0",
  name: "Navigation Watch",
  capabilities: ["recorder.navigationWatch"],
  navigationWatch: { warnOnHttp: true, warnOnHostChange: true },
};

export const assertionCoach: z.infer<typeof assertionManifest> = {
  formatVersion: 1,
  id: "testimprint.assertion-coach",
  version: "1.0.0",
  name: "Assertion Coach",
  capabilities: ["recorder.assertionCoach"],
  assertionCoach: { checkAfterLastAction: true },
};

export const builtInAddons = [selectorAdvisor, repeatClickDetector, navigationWatch, assertionCoach];
