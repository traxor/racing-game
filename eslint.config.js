// ESLint flat config: typescript-eslint recommended (type-aware) + a few sensible extras.
// Prettier owns formatting (eslint-config-prettier turns off the conflicting rules).
//
// typescript-eslint cannot use TypeScript 7; see eslint.shim.js.
import "./eslint.shim.js"; // must come first
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      ".claude/**",
      "dist/**",
      "dist-server/**",
      "dist-accounts/**",
      "node_modules/**",
      "public/**",
      "scripts/probes/**",
      "vite.config.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked.map((c) => ({ ...c, files: ["src/**/*.ts"] })),
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      // Existing code uses `arr[i]!` freely (no noUncheckedIndexedAccess); not worth churning.
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      eqeqeq: ["error", "always"],
      "no-console": ["error", { allow: ["warn", "error", "info", "log"] }],
    },
  },
  {
    // Plain JS tooling files: no type information.
    files: ["**/*.{js,mjs}"],
    languageOptions: { globals: { ...globals.node } },
  },
  prettier,
);
