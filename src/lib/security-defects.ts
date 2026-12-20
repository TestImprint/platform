export const DEFECT_STATES = ["open", "in_progress", "resolved"] as const;

export type SecurityDefect = {
  id: string;
  index: number;
  version: number;
  status: typeof DEFECT_STATES[number];
  assigneeId: string;
};
