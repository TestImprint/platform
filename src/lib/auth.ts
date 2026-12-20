import { queryOptions, useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import type { WorkspaceRole, WorkspacePermission } from "./permissions";

export type ActiveWorkspace = {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
  permissions: WorkspacePermission[];
};

export type AuthUser = {
  id: string;
  email: string;
  workspace: string;
  name: string | null;
  image: string | null;
  compactMode: boolean;
  activeWorkspace: ActiveWorkspace | null;
  isSuperAdmin?: boolean;
  hasPendingInvitation?: boolean;
  hosted?: boolean;
  platformAdmin?: boolean;
} | null;

class AuthRequestError extends Error {
  constructor(readonly status: number) {
    super("Unable to verify your session. Please try again when the server is available.");
    this.name = "AuthRequestError";
  }
}

export const authQueryOptions = queryOptions({
  queryKey: ["auth", "me"],
  queryFn: async ({ signal }): Promise<AuthUser> => {
    const res = await fetch("/api/auth/me", { signal });
    if (res.status === 401) return null;
    if (!res.ok) throw new AuthRequestError(res.status);
    return res.json();
  },
  staleTime: 30_000,
  refetchOnWindowFocus: "always",
  // A development API restart must not become a cached sign-out.
  retry: (failureCount, error) => failureCount < 6 && (
    error instanceof TypeError || error instanceof AuthRequestError &&
    (error.status >= 500 || error.status === 408 || error.status === 429)
  ),
  retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 10_000),
});

export function useAuth() {
  const { data: user, isLoading } = useQuery(authQueryOptions);
  return { user: user ?? null, isLoading, isAuthenticated: !!user };
}

export function useSignOut() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async () => {
      await fetch("/api/auth/signout", { method: "POST" });
    },
    onSuccess: () => {
      queryClient.setQueryData(["auth", "me"], null);
    },
  });
}
