import { useDraftProject, ProjectSelect } from "@/components/Projects";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { planningQuery, type ReleaseSummary } from "@/lib/release-api";
import Icon from "../navbar/Icon";
import { usePlanningAction } from "./PlanningUI";
import "./create-dialog.css";

type Props = {
  kind: "release" | "plan";
  releases: ReleaseSummary[];
  onClose: () => void;
};

export default function CreateDialog({ kind, releases, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [creationProject, setCreationProject] = useDraftProject();
  const plan = kind === "plan";
  const navigate = useNavigate();
  const action = usePlanningAction();
  const suites = useQuery({
    ...planningQuery<{ id: string; name: string }[]>("/api/suites"),
    enabled: plan,
  });

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    nameInput.current?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || action.isPending) return;
    const fields = new FormData(event.currentTarget);
    const date = fields.get("targetDate");
    const body = plan
      ? {
          name: name.trim(),
          releaseId: fields.get("releaseId") || null,
          suiteId: fields.get("suiteId") || null,
        }
      : { projectId: creationProject, name: name.trim(), targetDate: date ? `${date}T12:00:00.000Z` : null };
    action.mutate(
      { path: plan ? "/api/test-plans" : "/api/releases", body },
      {
        onSuccess: ({ id }: { id: string }) => {
          onClose();
          void navigate({ to: plan ? "/dashboard/test-plans/$id" : "/dashboard/releases/$id", params: { id } });
        },
      },
    );
  }

  return (
    <dialog
      ref={dialog}
      className="rl-create"
      aria-labelledby="rl-create-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!action.isPending) onClose();
      }}
    >
      <form onSubmit={submit}>
        <header>
          <h2 id="rl-create-heading" className="font-display">
            {plan ? "New test plan" : "New release"}
          </h2>
          <button type="button" aria-label="Close" disabled={action.isPending} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <fieldset disabled={action.isPending}>
          {!plan && <label>Project<ProjectSelect value={creationProject} onChange={setCreationProject} /></label>}
          <label>
            {plan ? "Plan name" : "Release name"}
            <input
              ref={nameInput}
              required
              maxLength={180}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={plan ? "Checkout acceptance" : "Checkout launch"}
              className="rl-field"
            />
          </label>
          {plan ? (
            <>
              <label>
                Release
                <select name="releaseId" className="rl-field" aria-label="Release">
                  <option value="">Independent plan</option>
                  {releases
                    .filter(({ status }) => status !== "released" && status !== "archived")
                    .map((release) => (
                      <option key={release.id} value={release.id}>
                        {release.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Automation suite
                <select
                  name="suiteId"
                  className="rl-field"
                  aria-label="Automation suite"
                  disabled={suites.isLoading}
                >
                  <option value="">{suites.isLoading ? "Loading suites…" : "Manual execution only"}</option>
                  {suites.data?.map((suite) => (
                    <option key={suite.id} value={suite.id}>
                      {suite.name}
                    </option>
                  ))}
                </select>
              </label>
              {suites.error && (
                <p role="alert">
                  Couldn’t load suites. You can still create a manual plan.{" "}
                  <button type="button" onClick={() => void suites.refetch()}>
                    Retry
                  </button>
                </p>
              )}
            </>
          ) : (
            <label>
              <span>
                Target date <small>Optional</small>
              </span>
              <input type="date" name="targetDate" className="rl-field" aria-label="Target date" />
            </label>
          )}
          {action.error && <p role="alert">{action.error.message}</p>}
        </fieldset>
        <footer>
          <button type="button" className="rl-button" disabled={action.isPending} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="rl-button rl-primary" disabled={!name.trim() || action.isPending}>
            {action.isPending ? "Creating…" : plan ? "Create test plan" : "Create release"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
