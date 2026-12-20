/** The appliance and existing installations keep their original behavior. */
export function isHosted(): boolean {
  const mode = process.env.TESTIMPRINT_DEPLOYMENT_MODE ?? "self-hosted";
  if (mode !== "hosted" && mode !== "self-hosted") {
    throw new Error("TESTIMPRINT_DEPLOYMENT_MODE must be hosted or self-hosted");
  }
  return mode === "hosted";
}
