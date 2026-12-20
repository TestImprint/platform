import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
const dockerfile = await readFile(new URL("../Dockerfile", import.meta.url), "utf8");
const version = lock.packages["node_modules/playwright"].version;
const image = dockerfile.match(/FROM mcr\.microsoft\.com\/playwright:v([^\s-]+)-/);
assert(image, "Dockerfile must pin an official Playwright image");
assert.equal(image[1], version, "Docker browsers must match the exact locked Playwright package");
console.log(`Container browser version matches Playwright ${version}.`);
