import path from "node:path";
import type { NextConfig } from "next";

// Sent with every response. A script policy needs per-request nonces and is not set here.
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
  // Browsers ignore this over plain HTTP, so local development is unaffected.
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
];
const BASE_POLICY = "base-uri 'self'; object-src 'none'";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  // The type check needs more than 2 GB of memory. The image is built on small servers too, from code already checked.
  typescript: { ignoreBuildErrors: process.env.SKIP_TYPE_CHECK === "1" },
  // A lockfile in a parent folder would otherwise make Turbopack treat that folder as the root.
  turbopack: { root: path.resolve(__dirname) },
  allowedDevOrigins: ["127.0.0.1"],
  serverExternalPackages: ["sharp", "bullmq", "ioredis"],
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // The chat window is framed by the agencies' own sites. Everything else may only be framed by us.
      { source: "/widget/:path*", headers: [{ key: "Content-Security-Policy", value: BASE_POLICY }] },
      {
        source: "/((?!widget/).*)",
        headers: [
          { key: "Content-Security-Policy", value: `${BASE_POLICY}; frame-ancestors 'self'` },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
    ];
  },
};

export default nextConfig;
