import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored browser distribution; see public/live2d/widget/README.md.
    "public/live2d/widget/**",
    // Vendored Live2D Cubism Core runtime.
    "public/live2d/cubism/live2dcubismcore.min.js",
  ]),
]);

export default eslintConfig;
