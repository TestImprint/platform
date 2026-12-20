export type DefectProvider = "jira" | "linear" | "github" | "clickup";
export type DefectConnectionSummary = { id: string; name: string; provider: DefectProvider; enabled: boolean; config: Record<string, string>; hasToken: boolean };
export type DefectLinkSummary = {
  id: string; clusterId: string; connectionId: string; issueId: string | null; issueKey: string | null; issueUrl: string | null;
  remoteStatus: string | null; remoteState: string | null; syncState: string; lastError: string | null; lastSyncedAt: string | null;
  connection: { id: string; name: string; provider: DefectProvider; enabled: boolean };
};
