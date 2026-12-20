/** Stable wire names for one-time case definition imports and downloads. */
export const caseFormats = {
  playwright: { label: "Playwright · JavaScript", extension: ".spec.js", accept: ".js,.jsx,.mjs,.cjs,.ts,.tsx,.mts,.cts" },
  "playwright-ts": { label: "Playwright · TypeScript", extension: ".spec.ts", accept: ".ts,.tsx,.mts,.cts,.js,.jsx,.mjs,.cjs" },
  pytest: { label: "pytest · Python", extension: ".py", accept: ".py" },
  "xunit-csharp": { label: ".NET · xUnit (C#)", extension: ".cs", accept: ".cs" },
  nunit: { label: ".NET · NUnit (C#)", extension: ".cs", accept: ".cs" },
  mstest: { label: ".NET · MSTest (C#)", extension: ".cs", accept: ".cs" },
  cypress: { label: "Cypress · JavaScript", extension: ".cy.js", accept: ".js,.jsx,.mjs,.cjs,.ts,.tsx,.mts,.cts" },
  junit: { label: "JUnit XML", extension: ".junit.xml", accept: ".xml" },
  xunit: { label: "xUnit.net XML", extension: ".xunit.xml", accept: ".xml" },
} as const;
export type CaseFormat = keyof typeof caseFormats;
export const isCaseFormat = (name: string): name is CaseFormat => Object.hasOwn(caseFormats, name);
export const caseFormatOptions = Object.entries(caseFormats).map(([id, entry]) => ({
  id: id as CaseFormat, label: entry.label, formats: entry.accept.split(",").join(", "), status: "ready" as const,
}));

export type CasePreview = {
  revision: string;
  warnings: string[];
  cases: {
    id: string; title: string; file: string; suite: string; steps: number;
    existing: boolean; existingTitle?: string; protected: boolean;
  }[];
};
