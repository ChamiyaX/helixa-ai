import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Static security headers. The Content-Security-Policy (with a per-request
// nonce) and Cross-Origin-Opener-Policy are set per path in src/proxy.ts.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  ...(isProd
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
    : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  output: "standalone",
  // npm workspaces: dependencies live in the repository root's node_modules.
  outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
  transpilePackages: [
    "@helixa/billing",
    "@helixa/config",
    "@helixa/core",
    "@helixa/crypto",
    "@helixa/ingest",
    "@helixa/ai",
    "@helixa/jobs",
    "@helixa/meta",
  ],
  // Redis/BullMQ stay as Node modules on the server.
  serverExternalPackages: ["bullmq", "ioredis", "undici"],
  experimental: {
    // Knowledge uploads (20 MB files) go through a server action; the proxy
    // buffers bodies too. Every action still authorizes before reading files.
    serverActions: { bodySizeLimit: "21mb" },
    proxyClientMaxBodySize: "21mb",
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
