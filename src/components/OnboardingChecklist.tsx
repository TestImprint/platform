import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { onboardingQueryOptions } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import Icon from "./navbar/Icon";
import "./onboarding-checklist.css";

type Step = {
  id: "hasFlow" | "hasAssertion" | "hasPassedRun";
  title: string;
  description: string;
  cta: string;
  to: string;
  event: string;
};

const STEPS: Step[] = [
  {
    id: "hasFlow",
    title: "Record a test",
    description: "Use Cloud Recorder or the Chrome extension to capture your steps.",
    cta: "Open Cloud Recorder",
    to: "/dashboard/cloud-recorder",
    event: "recorder_opened",
  },
  {
    id: "hasAssertion",
    title: "Check the result",
    description: "Confirm that the expected page, message or value appears.",
    cta: "Add assertion",
    to: "/dashboard/flows",
    event: "flow_opened",
  },
  {
    id: "hasPassedRun",
    title: "Verify a passing run",
    description: "Pass all required checks on your app. Demo runs don’t count.",
    cta: "Run your test",
    to: "/dashboard/flows",
    event: "run_opened",
  },
];

export default function OnboardingChecklist({ hasActivity = false }: { hasActivity?: boolean }) {
  const [open, setOpen] = useState<boolean>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const canWrite = can(workspace, "flows:write");
  const canRun = can(workspace, "runs:execute");
  const canSeed = canWrite && can(workspace, "suites:write");
  const canRemoveDemo = canSeed && can(workspace, "flows:delete") && can(workspace, "suites:delete") && can(workspace, "schedules:manage");
  const { data: status } = useQuery(onboardingQueryOptions());

  function track(name: string) {
    void fetch("/api/onboarding/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) }).catch(() => {});
  }

  const dismissMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/onboarding/dismiss", { method: "POST" });
      if (!response.ok) throw new Error("Could not dismiss the guide.");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["onboarding"] }),
  });

  const demoMutation = useMutation({
    mutationFn: async (method: "POST" | "DELETE"): Promise<{ message?: string }> => {
      const res = await fetch("/api/onboarding/seed", { method });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: () => {
      // Invalidate every list the demo data populates so the dashboard refreshes
      queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      queryClient.invalidateQueries({ queryKey: ["flows"] });
      queryClient.invalidateQueries({ queryKey: ["runs"] });
      queryClient.invalidateQueries({ queryKey: ["healing"] });
      queryClient.invalidateQueries({ queryKey: ["suites"] });
    },
  });

  if (!status || status.dismissedAt) return null;

  const completedCount = STEPS.filter((s) => status[s.id]).length;
  const allDone = completedCount === STEPS.length;
  const isEmpty = !status.hasFlow && !status.hasRun;
  const isNew = isEmpty && !hasActivity && !status.hasDemoData && !status.hasEnvironment && !status.hasIntegration && !status.hasApiKey;
  const expanded = open ?? (isNew && !user?.compactMode);
  const nextStep = STEPS.find((step) => !status[step.id]);

  return (
    <div className="first-test">
      <div className="first-test-bar">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="first-test-steps"
          className="first-test-toggle"
          onClick={() => setOpen(!expanded)}
        >
          <span className="first-test-title">First test guide</span>
          <span className="first-test-meter" aria-hidden="true">
            {STEPS.map((step) => <span key={step.id} data-done={status[step.id]} />)}
          </span>
          <span className="first-test-count">{completedCount}/{STEPS.length}<span className="first-test-wide"> complete</span></span>
          {status.hasDemoData && <span className="first-test-demo">Demo<span className="first-test-wide"> data loaded</span></span>}
          <Icon name="down" />
        </button>
        <button
          type="button"
          onClick={() => dismissMutation.mutate()}
          disabled={dismissMutation.isPending}
          aria-label="Dismiss checklist"
          title="Dismiss checklist"
          className="first-test-dismiss"
        >
          <Icon name="close" />
        </button>
      </div>

      <div id="first-test-steps" hidden={!expanded}>
        <h2 className="font-display">
          {allDone ? "Your first test is verified." : isNew
            ? "Welcome to TestImprint. Let's run your first test."
            : "Finish setting up your first test."}
        </h2>
        <ol>
          {STEPS.map((step, index) => {
            const done = status[step.id];
            return (
              <li key={step.id} data-next={step === nextStep} data-done={done}>
                <span className="first-test-number" aria-hidden="true">{done ? "✓" : index + 1}</span>
                <div>
                  <h3>{step.title}{done && <span className="sr-only"> completed</span>}</h3>
                  {!done && <p>{step.description}</p>}
                </div>
                {!done && (
                  <button
                    type="button"
                    className="first-test-action"
                    disabled={!(step.id === "hasPassedRun" ? canRun : canWrite) || (step.id !== "hasFlow" && !status.hasFlow)}
                    onClick={() => {
                      track(step.event);
                      if (step.id !== "hasFlow" && status.latestFlow) {
                        navigate({ to: "/dashboard/flows/$id", params: { id: status.latestFlow.id } });
                      } else {
                        navigate({ to: step.to });
                      }
                    }}
                  >
                    {step.cta}
                  </button>
                )}
              </li>
            );
          })}
        </ol>

        {!allDone && status.hasFlow && (
          <div className="first-test-note">
            <p>Does your app require sign-in? Store credentials as secret environment variables and reference them in your test.</p>
            <Link to="/dashboard/settings" onClick={() => track("environment_opened")}>{status.hasEnvironment ? "Review environment" : "Set up environment"} →</Link>
          </div>
        )}
        {!allDone && status.lastRun && ["failed", "error"].includes(status.lastRun.status) && (
          <div role="status" className="first-test-note">
            <div>
              <strong>Your last attempt needs attention</strong>
              <p>{status.lastRun.error || "Check the target URL, environment, and runner availability in the run details."}</p>
            </div>
            <Link to="/dashboard/runs/$id" params={{ id: status.lastRun.id }}>Inspect the failure and retry →</Link>
          </div>
        )}
        {allDone && (
          <div className="first-test-note">
            <p>{status.hasIntegration && status.hasApiKey ? "Your workspace is connected. Keep building coverage." : "Connect GitHub or add failure notifications."}</p>
            <Link to="/dashboard/settings" onClick={() => track("ci_opened")}>Connect your workflow →</Link>
          </div>
        )}
        {canSeed && isEmpty && !status.hasDemoData && (
          <div className="first-test-note">
            <p>Explore a sample test, its run history and a suggested fix.</p>
            <button
              type="button"
              className="first-test-action"
              onClick={() => {
                // Keep the controls available as the workspace transitions out of its empty state.
                setOpen(true);
                demoMutation.mutate("POST");
              }}
              disabled={demoMutation.isPending}
            >
              {demoMutation.isPending ? "Loading…" : "Try with demo data"}
            </button>
          </div>
        )}
        {status.hasDemoData && (
          <div className="first-test-note">
            <p>Demo data is loaded. Only tests you create count toward this guide.</p>
            {canRemoveDemo && (
              <button
                type="button"
                className="first-test-action"
                onClick={() => demoMutation.mutate("DELETE")}
                disabled={demoMutation.isPending}
              >
                {demoMutation.isPending ? "Clearing…" : "Clear demo data"}
              </button>
            )}
          </div>
        )}
      </div>
      {dismissMutation.error && <p role="alert">{dismissMutation.error.message}</p>}
      {demoMutation.error && <p role="alert">{demoMutation.error.message}</p>}
      {demoMutation.data?.message && <p role="status">{demoMutation.data.message}</p>}
    </div>
  );
}
