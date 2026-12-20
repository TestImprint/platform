import { redirect } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { authQueryOptions } from "./auth";
import type { InvitationPreview } from "./api";

export type InvitedAccount = InvitationPreview & { token: string };

type InvitationSearch = { invite?: string };

export function validateInvitationSearch(search: Record<string, unknown>): InvitationSearch {
  if (!Object.hasOwn(search, "invite")) return {};
  // An empty or malformed invitation must never silently create a personal workspace.
  const token = search.invite;
  return { invite: typeof token === "string" && /^[\w-]{1,256}$/.test(token) ? token : "invalid" };
}

export async function redirectSignedIn({ context, search }: {
  context: { queryClient: QueryClient };
  search: InvitationSearch;
}) {
  const user = await context.queryClient.ensureQueryData(authQueryOptions);
  if (!user) return;
  if (search.invite) {
    throw redirect({ to: "/invite/$token", params: { token: search.invite }, replace: true });
  }
  throw redirect({ to: "/dashboard" });
}

export function ssoUrl(startUrl: string, token?: string) {
  return token ? startUrl + "?returnTo=" + encodeURIComponent("/invite/" + token) : startUrl;
}

export function redirectToRequiredSso(
  response: { ssoRequired?: boolean; ssoStartUrl?: string },
  token?: string,
) {
  const start = response.ssoStartUrl;
  if (!response.ssoRequired || typeof start !== "string" || !/^\/api\/auth\/sso\/[\w-]+\/start$/.test(start)) {
    return false;
  }
  window.location.assign(ssoUrl(start, token));
  return true;
}
