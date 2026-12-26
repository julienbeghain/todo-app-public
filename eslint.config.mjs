import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Every public Convex function is built through the owner check in convex/owner.ts.
  {
    files: ["convex/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(\\./|(\\.\\./)+)_generated/server$",
              importNames: ["query", "mutation", "action", "httpAction"],
              message: "Build public functions with ownerQuery and ownerMutation from convex/owner.ts.",
            },
            {
              group: ["convex/server"],
              importNames: ["queryGeneric", "mutationGeneric", "actionGeneric", "httpActionGeneric"],
              message: "Build public functions with ownerQuery and ownerMutation from convex/owner.ts.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // The Scenario server's build output (next.config.ts distDir switch):
    ".next-scn/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Convex writes these files; they are not ours to lint:
    "convex/_generated/**",
    // Worktrees of this repo, with their own build output:
    ".claude/**",
  ]),
]);

export default eslintConfig;
