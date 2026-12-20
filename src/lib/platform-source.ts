// Builds of forks can point users to the corresponding source for that version.
// Vite publishes this URL in the web bundle. Never put credentials in it.
const officialSource = "https://github.com/TestImprint/platform";
const configured = import.meta.env?.VITE_TESTIMPRINT_SOURCE_URL?.trim();

function sourceURL(): string {
  if (!configured) return officialSource;
  const url = new URL(configured);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("VITE_TESTIMPRINT_SOURCE_URL must be an HTTPS URL without credentials.");
  }
  return url.href;
}

export const platformSource = sourceURL();
