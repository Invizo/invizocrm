import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // The two database clients are the only way in, so workspace separation cannot be skipped by accident.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@prisma/client", importNames: ["PrismaClient"], message: "Use workspaceDb or systemDb from @/lib/db." },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        { object: "process", property: "env", message: "Read settings() from @/lib/settings/env." },
      ],
    },
  },
  {
    files: ["lib/db/index.ts", "lib/settings/**", "scripts/**", "tests/**", "instrumentation.ts", "**/*.test.ts", "*.config.*"],
    rules: { "no-restricted-imports": "off", "no-restricted-properties": "off" },
  },
  globalIgnores([".next/**", ".private/**", "out/**", "build/**", "next-env.d.ts", ".claude/**", "public/**"]),
]);
