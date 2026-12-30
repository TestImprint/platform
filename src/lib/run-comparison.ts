/** Deltas are current minus baseline. Missing times and images are never substituted. */
export type StepComparison = {
  stepIndex: number;
  baselineStepIndex: number;
  baselineStatus: string;
  baselineDuration: number | null;
  durationDeltaMs: number | null;
  durationDeltaPercent: number | null;
  regression: boolean;
  currentImageUrl: string | null;
  baselineImageUrl: string | null;
};

export type RunComparison =
  | { available: false; reason: string }
  | {
      available: true;
      baselineRunId: string;
      baselineCreatedAt: string;
      baselineDuration: number | null;
      durationDeltaMs: number | null;
      steps: StepComparison[];
      regressionCount: number;
    };

/** A single run is noisy. Require both an absolute and a relative increase. */
export const STEP_REGRESSION_MS = 250;
export const STEP_REGRESSION_PERCENT = 50;
