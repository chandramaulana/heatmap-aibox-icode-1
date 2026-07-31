/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Ada lockfile lain di parent dir; kunci root ke folder proyek ini.
  turbopack: { root: __dirname },
  // sharp is a native module; keep it external so Next doesn't try to bundle it.
  serverExternalPackages: ["sharp"],
};

module.exports = nextConfig;
