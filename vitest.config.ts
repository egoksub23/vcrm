import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "widget/src/**/*.test.ts"],
    // Global setup: mocks appStorage() with an in-memory implementation so
    // sign/compliance tests do not need a real MinIO instance.
    setupFiles: ["./src/test/storage-mock.ts"],
    // Dummy secrets — encryption.ts / webhook-signature.ts read these
    // at module load. Tests never hit a real Meta/Supabase service, so
    // any 32-byte hex / non-empty string will do; keep them lexically
    // identical to the CI build env so behaviour matches.
    env: {
      ENCRYPTION_KEY:
        "0000000000000000000000000000000000000000000000000000000000000000",
      META_APP_SECRET: "test-meta-app-secret",
    },
    clearMocks: true,
    // next-auth imports "next/server" without a file extension. Next's bundler
    // resolves that, plain Node does not, so let Vite process the package.
    server: { deps: { inline: ["next-auth", "@auth/core"] } },
  },
});
