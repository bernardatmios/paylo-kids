/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // This project lives in its own repo; pin the tracing root so Next doesn't
  // pick up an unrelated lockfile higher up the filesystem.
  outputFileTracingRoot: import.meta.dirname,
};

export default nextConfig;
