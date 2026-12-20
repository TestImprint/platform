import { randomBytes } from "node:crypto";
import { closeSync, openSync, writeFileSync } from "node:fs";

const secret = () => randomBytes(32).toString("hex");
const config = [
  "DATABASE_URL=file:./dev.db",
  "AUTH_SECRET=" + secret(),
  "ENVIRONMENT_SECRET_KEY=" + secret(),
  "",
].join("\n");

// Never overwrite keys or truncate a database on a repeated setup.
writeFileSync(new URL("../.env", import.meta.url), config, { flag: "wx", mode: 0o600 });
closeSync(openSync(new URL("../prisma/dev.db", import.meta.url), "a", 0o600));
console.log("Created local development configuration. Keep .env private.");
