import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // The Scenario server (scenario/run.ts) runs a second `next dev` and needs its own build directory.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The Dockerfile runs `.next/standalone/server.js`, with only the files the server needs.
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  agentRules: false,
};

export default nextConfig;
