import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { dailyOutcomes, type RunHistoryData } from "@/lib/run-history";
import { dayLabel, duration } from "./run-history/presentation";

const tick = { fontSize: 11, fill: "var(--workspace-muted)" };
const tooltip = {
  background: "var(--workspace-panel)",
  border: "1px solid var(--workspace-border)",
  borderRadius: 8,
};
const colors = {
  passed: "var(--color-emerald-400)",
  failed: "var(--color-rose-400)",
  error: "var(--color-amber-400)",
};

export default function RunAnalyticsCharts({
  days,
  today,
  buckets,
}: Pick<RunHistoryData, "today" | "buckets"> & { days: number }) {
  if (!buckets.length) return <p>No completed runs in this date range.</p>;
  const data = dailyOutcomes(today, days, buckets);
  const xAxis = (
    <XAxis dataKey="date" minTickGap={18} tickFormatter={dayLabel} tick={tick} tickLine={false} axisLine={false} />
  );
  const grid = <CartesianGrid vertical={false} strokeDasharray="3 4" stroke="var(--workspace-border)" />;
  const tooltipProps = { contentStyle: tooltip, labelFormatter: (value: unknown) => dayLabel(String(value)) };
  return (
    <>
      <div>
        <div className="rh-line">
          <h2>Daily outcomes</h2>
          <small className="rh-inline">
            <span data-status="passed">Passed</span>
            <span data-status="failed">Failed</span>
            <span data-status="error">Error</span>
          </small>
        </div>
        <ResponsiveContainer width="100%" height={164}>
          <BarChart data={data} margin={{ top: 12, right: 12 }}>
            {grid}
            {xAxis}
            <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} width={32} />
            <Tooltip {...tooltipProps} cursor={{ fill: "var(--workspace-hover)" }} />
            <Bar dataKey="passed" name="Passed" stackId="status" fill={colors.passed} maxBarSize={36} />
            <Bar dataKey="failed" name="Failed" stackId="status" fill={colors.failed} maxBarSize={36} />
            <Bar dataKey="error" name="Error" stackId="status" fill={colors.error} maxBarSize={36} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div>
        <h2>Average duration</h2>
        {data.some((d) => d.avgDuration !== null) ? (
          <ResponsiveContainer width="100%" height={164}>
            <LineChart data={data} margin={{ top: 12, right: 12 }}>
              {grid}
              {xAxis}
              <YAxis tick={tick} tickLine={false} axisLine={false} tickFormatter={duration} width={58} />
              <Tooltip {...tooltipProps} formatter={(v) => [duration(Number(v)), "Avg. duration"]} />
              <Line
                type="linear"
                dataKey="avgDuration"
                stroke="var(--workspace-accent)"
                dot={{ r: 2 }}
                strokeWidth={2}
                connectNulls={false}
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <p>No recorded durations in this date range.</p>
        )}
      </div>
    </>
  );
}
