export function previousNamespace(): string | undefined {
  const value = typeof process === "undefined"
    ? undefined
    : process.env.TESTIMPRINT_PREVIOUS_NAMESPACE?.trim();
  return value && value !== "testimprint" && /^[a-z][a-z0-9-]{0,31}$/.test(value) ? value : undefined;
}

export function normalizeExecutionParameters(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const parameters = value as Record<string, unknown>;
  const namespace = previousNamespace();
  if (!namespace) return parameters;

  const previousKey = `__${namespace}`;
  if (!Object.hasOwn(parameters, previousKey)) return parameters;
  const { [previousKey]: previous, ...current } = parameters;
  return Object.hasOwn(current, "__testimprint") ? current : { ...current, __testimprint: previous };
}

export function normalizeSuiteExecutionConfig(config: Record<string, unknown>): Record<string, unknown> {
  const parameters = config?.parameters;
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) return config;
  const normalized = normalizeExecutionParameters(parameters);
  return normalized === parameters ? config : { ...config, parameters: normalized };
}

export function canonicalReportProperty(name: string): string {
  const namespace = previousNamespace();
  if (!namespace) return name;

  const prefix = `${namespace}.`;
  if (name.startsWith(prefix)) return `testimprint.${name.slice(prefix.length)}`;
  const uppercase = namespace.toUpperCase();
  if (name === `${uppercase}_FLOW_ID`) return "TESTIMPRINT_FLOW_ID";
  if (name === `${uppercase}_DEFINITION_HASH`) return "TESTIMPRINT_DEFINITION_HASH";
  return name;
}

export function canonicalReportIssueType(type: string | undefined): string | undefined {
  const namespace = previousNamespace();
  if (namespace && type === `${namespace[0].toUpperCase()}${namespace.slice(1)}QualityGate`) {
    return "TestImprintQualityGate";
  }
  return type;
}
