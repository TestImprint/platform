import { dailyOutcomes, type RunHistoryData } from "@/lib/run-history";

export type Period = 7 | 30 | 90;

// For a quarter, keep the last full week together and shorten the oldest group.
export function activityBars(data: Pick<RunHistoryData, "today" | "buckets">, days: Period) {
  const daily = dailyOutcomes(data.today, days, data.buckets);
  const size = days === 90 ? 7 : 1;
  const bars = [];
  for (let end = daily.length; end > 0; end -= size) {
    const start = Math.max(0, end - size);
    const bar = { start: daily[start].date, end: daily[end - 1].date, passed: 0, failed: 0, error: 0 };
    for (const day of daily.slice(start, end)) {
      bar.passed += day.passed;
      bar.failed += day.failed;
      bar.error += day.error;
    }
    bars.push({ ...bar, total: bar.passed + bar.failed + bar.error });
  }
  return bars.reverse();
}

export function axisStep(max: number) {
  const step = Math.max(1, max / 3);
  const magnitude = 10 ** Math.floor(Math.log10(step));
  return Math.ceil(step / magnitude) * magnitude;
}
