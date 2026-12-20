// Runs before tsx and application imports. Prisma's generated module and dotenv
// may inspect .env before a client constructor, so guard the child environment
// itself as well as disabling constructor env-file loading. This is process
// configuration isolation, not an OS/filesystem sandbox.
if (process.env.TESTIMPRINT_ISOLATED_RUNNER === "1") {
  const original = process.env;
  const allowed = new Set(Object.keys(original));
  process.env = new Proxy(original, {
    get(target, key) { return typeof key !== "string" || allowed.has(key) ? Reflect.get(target, key) : undefined; },
    set(target, key, value) { if (typeof key !== "string" || allowed.has(key)) Reflect.set(target, key, value); return true; },
    defineProperty(target, key, descriptor) { if (typeof key !== "string" || allowed.has(key)) return Reflect.defineProperty(target, key, descriptor); return true; },
    ownKeys(target) { return Reflect.ownKeys(target).filter((key) => typeof key !== "string" || allowed.has(key)); },
    getOwnPropertyDescriptor(target, key) { return typeof key !== "string" || allowed.has(key) ? Reflect.getOwnPropertyDescriptor(target, key) : undefined; },
  });
}
