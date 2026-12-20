import { createFileRoute, redirect } from "@tanstack/react-router";
import { authQueryOptions } from "@/lib/auth";

export const Route = createFileRoute("/")({
  beforeLoad: async ({ context }) => {
    const user = await context.queryClient.ensureQueryData(authQueryOptions);
    throw redirect({ to: user ? "/dashboard" : "/signin", replace: true });
  },
});
