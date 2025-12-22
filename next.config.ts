import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    turbopack: {
      root: __dirname,
    },
  },
  // Configure allowed origins for development
  ...(process.env.NODE_ENV === 'development' && {
    allowedDevOrigins: ['172.28.50.250'],
  }),
};

export default nextConfig;
