import { randomUUID } from "node:crypto";
import type { NextConfig } from "next";

// Next evaluates this file in several build workers; the inherited env var keeps one ID per build.
process.env.HUM2MUSIC_BUILD_ID ||= process.env.BUILD_ID || `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
const buildId = process.env.NODE_ENV === "production" ? process.env.HUM2MUSIC_BUILD_ID : "development";
const backendUrl = process.env.BACKEND_INTERNAL_URL ?? "http://localhost:8000";

const nextConfig: NextConfig = {
  output: "standalone",
  generateBuildId: () => buildId,
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000",
    NEXT_PUBLIC_BUILD_ID: buildId,
  },
  experimental: {
    proxyTimeout: 120_000,
  },
  async rewrites() {
    return [{ source: "/backend/:path*", destination: `${backendUrl}/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/((?!_next/static|_next/image|favicon.ico|manifest.json|backend/).*)",
        headers: [{ key: "Cache-Control", value: "no-store, must-revalidate" }],
      },
    ];
  },
};

export default nextConfig;
