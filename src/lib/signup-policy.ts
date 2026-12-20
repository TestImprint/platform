import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "./fetch-json";

export function useSignupPolicy() {
  return useQuery({
    queryKey: ["auth", "signup-policy"],
    queryFn: () => fetchJson<{ hosted: boolean; google?: boolean }>("/api/auth/signup-policy"),
    staleTime: 60_000,
    retry: 1,
  });
}
