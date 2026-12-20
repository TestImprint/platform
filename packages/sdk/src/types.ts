/**
 * Curated type aliases extracted from the generated OpenAPI types. The
 * generated `paths` and `components` are deeply nested and verbose; these
 * aliases give consumers ergonomic, well-named types to import.
 */
import type { components } from "./generated/types.js";

export type Schemas = components["schemas"];

// Projects
export type Project = Schemas["Project"];
export type ProjectCounts = Schemas["ProjectCounts"];
export type ProjectList = Schemas["ProjectList"];
export type ProjectCreate = Schemas["ProjectCreate"];
export type ProjectUpdate = Schemas["ProjectUpdate"];
export type ProjectMove = Schemas["ProjectMove"];
export type ProjectMoveResult = Schemas["ProjectMoveResult"];
export type ProjectResponse = Schemas["ProjectResponse"];
export type ReportPlacement = Schemas["ReportPlacement"];

// Flows
export type FlowSummary = Schemas["FlowSummary"];
export type FlowDetail = Schemas["FlowDetail"];
export type FlowStep = Schemas["FlowStep"];
export type ApiRequestDefinition = Schemas["ApiRequestDefinition"];
export type ApiXmlAssertion = Schemas["ApiXmlAssertion"];
export type RunDispatch = Schemas["RunDispatch"];

// Runs
export type Run = Schemas["RunListItem"];
export type QualityVerdict = {
  status: "pending" | "passed" | "failed";
  terminal: boolean;
  rootRunId: string;
  effectiveRunId: string;
  reasons: string[];
  attempt: number;
  attempts: number;
  quarantined: boolean;
};
export type RunDetail = Schemas["RunDetail"] & { qualityVerdict: QualityVerdict };
export type StepResult = Schemas["StepResult"];
export type RunAnalyticsBucket = Schemas["RunAnalyticsBucket"];
export type RunShareLink = Schemas["RunShareLink"];
export type PublicRun = Schemas["PublicRun"];
export type RunAnalysis = Schemas["RunAnalysis"];

// Suites & schedules
export type Suite = Schemas["Suite"];
export type SuiteDetail = Schemas["SuiteDetail"];
export type Schedule = Schemas["Schedule"];
export type ScheduleCreate = Schemas["ScheduleCreate"];
export type ScheduleUpdate = Schemas["ScheduleUpdate"];

// Test cases
export type TestCaseSummary = Schemas["TestCaseSummary"];
export type TestCaseDetail = Schemas["TestCaseDetail"];
export type TestCaseStep = Schemas["TestCaseStep"];
export type TestCaseResult = Schemas["TestCaseResult"];

// Environments
export type Environment = Schemas["Environment"];
export type EnvironmentVariable = Schemas["EnvironmentVariable"];
export type EnvironmentCreate = Schemas["EnvironmentCreate"];

// Integrations
export type Integration = Schemas["Integration"];
export type IntegrationCreate = Schemas["IntegrationCreate"];
export type IntegrationDelivery = Schemas["IntegrationDelivery"];

// Imports
export type JsonImportPayload = Omit<Schemas["JsonImportPayload"], "framework" | "environment" | "browser"> & Partial<Pick<Schemas["JsonImportPayload"], "framework" | "environment" | "browser">>;
export type ImportPayload = JsonImportPayload | JUnitImportPayload;
export type ImportTest = Schemas["ImportTest"];
export type ImportStep = Schemas["ImportStep"];

// Reports and reviewed automation exports
export type JUnitImportPayload = Omit<Schemas["JUnitImportPayload"], "framework"> & Partial<Pick<Schemas["JUnitImportPayload"], "framework">>;
export type ImportedReportSummary = Schemas["ImportedReportSummary"];
export type ReportBatch = Schemas["ReportBatch"];
export type AutomationTarget = Schemas["AutomationTarget"];
export type AutomationPreviewInput = Omit<Schemas["AutomationPreviewInput"], "includePlatformPolicies"> & { includePlatformPolicies?: boolean };
export type AutomationPreview = Schemas["AutomationPreview"];
export type AutomationBundleInput = Omit<Schemas["AutomationBundleInput"], "includePlatformPolicies"> & { includePlatformPolicies?: boolean };

// Workspaces
export type WorkspaceSummary = Schemas["WorkspaceSummary"];
export type WorkspaceMember = Schemas["WorkspaceMember"];
export type WorkspacePermission = Schemas["WorkspacePermissions"][number];
export type PermissionOverrides = Schemas["PermissionOverrides"];
export type WorkspaceMemberAccess = Schemas["WorkspaceMemberAccess"];
export type WorkspaceMemberUpdate = Schemas["WorkspaceMemberUpdate"];
export type WorkspaceInvitation = Schemas["WorkspaceInvitation"];
export type WorkspaceInvitationLink = Schemas["WorkspaceInvitationLink"];
export type ActiveWorkspace = Schemas["ActiveWorkspace"];

// Auth
export type ApiKey = Schemas["ApiKey"];
export type UserProfile = Schemas["UserProfile"];

// Healing
export type HealSuggestion = Schemas["HealSuggestion"];

// Locations
export type Location = Schemas["Location"];

// Quality Center
export type QualityPolicy = Schemas["QualityPolicy"];
export type QualityOverview = Schemas["QualityOverview"];
export type FailureClusterPage = Schemas["FailureClusterPage"];
export type VisualReviewPage = Schemas["VisualReviewPage"];
export type FlowFragmentInput = Schemas["FlowFragmentInput"];
export type FlowFragment = Schemas["FlowFragment"];
export type TestDataSet = Schemas["TestDataSet"];
export type ExecutionProfile = Schemas["ExecutionProfile"];
export type Artifact = Schemas["Artifact"];

// Re-export the generated paths & components for advanced use
export type { components, paths } from "./generated/types.js";

// Operational workflows and execution engines
export type PlatformRecord = Schemas["PlatformRecord"];
export type PlatformRecordPage = Schemas["PlatformRecordPage"];
export type PlatformOpsCapabilities = Schemas["PlatformOpsCapabilities"];
export type PlatformOutboxItem = Schemas["PlatformOutboxItem"];
export type PlatformHealth = Schemas["PlatformHealth"];
export type PlatformSearch = Schemas["PlatformSearch"];
export type OpsGitProjectInput = Schemas["OpsGitProjectInput"];
export type OpsFleetPolicy = Schemas["OpsFleetPolicy"];
export type OpsBackupPolicy = Schemas["OpsBackupPolicy"];
export type OpsSyntheticInput = Schemas["OpsSyntheticInput"];
export type DataConnectionInput = Schemas["DataConnectionInput"];
export type DataCheckInput = Schemas["DataCheckInput"];
export type DataJob = Schemas["DataJob"];
export type DataCheckResult = Schemas["DataCheckResult"];
export type DataCapabilities = Schemas["DataCapabilities"];
export type DataOverview = Schemas["DataOverview"];
export type QualityLabOverview = Schemas["QualityLabOverview"];
export type QualityLabJobInput = Schemas["QualityLabJobInput"];
export type QualityLabJob = Schemas["QualityLabJob"];
export type QualityLabCapabilities = Schemas["QualityLabCapabilities"];
export type QualityPairwiseInput = Schemas["QualityPairwiseInput"];
export type QualityCoverageInput = Schemas["QualityCoverageInput"];
export type QualityMutationImport = Schemas["QualityMutationImport"];
export type QualitySecurityImport = Schemas["QualitySecurityImport"];
export type QualityFuzzInput = Schemas["QualityFuzzInput"];
export type QualityLocalizationInput = Schemas["QualityLocalizationInput"];
export type QualityUpgradeInput = Schemas["QualityUpgradeInput"];
export type QualityMutationFixtureInput = Schemas["QualityMutationFixtureInput"];
export type QualityMutationAdapterInput = Schemas["QualityMutationAdapterInput"];
export type QualityZapInput = Schemas["QualityZapInput"];
export type BrowserCloudConfig = Schemas["BrowserCloudConfig"];
export type BrowserCloudOverview = Schemas["BrowserCloudOverview"];
export type BrowserCloudProviderInput = Schemas["BrowserCloudProviderInput"];
export type BrowserCloudProviderUpdate = Schemas["BrowserCloudProviderUpdate"];
export type BrowserCloudTargetInput = Schemas["BrowserCloudTargetInput"];
export type BrowserCloudTargetUpdate = Schemas["BrowserCloudTargetUpdate"];
export type BrowserCloudResult = Schemas["BrowserCloudResult"];
export type QualityLabGate = Schemas["QualityLabGate"];
export type BrowserExecutionContext = Schemas["BrowserExecutionContext"];
export type BrowserContextAction = Schemas["BrowserContextAction"];
export type WebAuthnAction = Schemas["WebAuthnAction"];
