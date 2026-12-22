import fs from "node:fs"
import path from "node:path"
import { defineConfig } from "vitest/config"

const partnerIdmlNormalizersPath = path.resolve(
  import.meta.dirname,
  "../src/partner-integrations/worker-idml-normalizers.ts",
)
const emptyPartnerIdmlNormalizersPath = path.resolve(
  import.meta.dirname,
  "./src/events/empty-partner-idml-normalizers.ts",
)

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "../src"),
      "@aquilla/idml-roundtrip": path.resolve(
        import.meta.dirname,
        "../packages/idml-roundtrip/src/index.ts",
      ),
      "@partner-idml-normalizers": fs.existsSync(partnerIdmlNormalizersPath)
        ? partnerIdmlNormalizersPath
        : emptyPartnerIdmlNormalizersPath,
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,js}"],
    // Builds the schema'd database once per run; every makeTestDb() is a copy
    // of it (db/shared/test-pg-harness.ts).
    globalSetup: ["./src/__tests__/helpers/pg-template-global-setup.ts"],
    // Tests run against real Postgres in-process (PGlite WASM). Each database
    // is CPU-heavy to start even as a copy, so cap parallelism to avoid
    // contention and give generous timeouts.
    testTimeout: 30000,
    hookTimeout: 30000,
    pool: "forks",
    minWorkers: 1,
    maxWorkers: 3,
  },
})
