import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

const typescriptFiles = [
  "src/**/*.{ts,tsx}",
  "packages/*/src/**/*.ts",
  "examples/**/*.ts",
  "scripts/sample-data/**/*.ts",
  "vite.config.ts",
];

export default [
  {
    ignores: [
      "dist/**",
      "build/**",
      "node_modules/**",
      "repos/**",
      "recorder/src-tauri/target/**",
      "**/target/**",
      "**/bin/**",
      "**/obj/**",
      "packages/*/src/generated/**",
      ".playwright-mcp/**",
    ],
  },
  {
    ...js.configs.recommended,
    files: typescriptFiles,
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: typescriptFiles,
  })),
  {
    files: typescriptFiles,
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      "no-undef": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unsafe-finally": "error",
      "prefer-const": "error",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    ...reactHooks.configs["recommended-latest"],
    files: ["src/**/*.tsx"],
  },
  {
    ...js.configs.recommended,
    files: ["extension/*.js", "recorder/ui/*.js"],
    languageOptions: {
      globals: { ...globals.browser, chrome: "readonly" },
    },
    rules: {
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    ...js.configs.recommended,
    files: ["test/**/*.mjs", "extension/test/**/*.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, chrome: "readonly", self: "readonly" },
    },
    rules: {
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
];
