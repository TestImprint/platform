import { useTheme } from "./ThemeProvider";

/** The navigation and desktop brand panel stay dark in both themes. */
export default function BrandLogo({ className = "", surface = "dark" }: {
  className?: string;
  surface?: "light" | "dark";
}) {
  const { resolved } = useTheme();
  const accent = surface === "dark" && resolved === "light" ? "#pearl" : "";
  return <img
    src={`/brand/testimprint-${surface}.svg${accent}`}
    alt="TestImprint"
    width={196}
    height={40}
    className={`block w-auto ${className}`}
  />;
}
