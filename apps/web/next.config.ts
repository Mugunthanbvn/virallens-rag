import type { NextConfig } from 'next';

// Express runs on its own port. The browser only ever talks to this origin, and `/api/*`
// is forwarded, so the session cookie stays first-party and SameSite=Lax works.
// Note: rewrites are resolved at build time for `output: 'standalone'`, so API_URL must be
// set when running `next build` (the Dockerfile sets it to the compose service name).
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  experimental: {
    // Uploads go through the rewrite; the default 10 MB cap would cut 25 MB files short.
    proxyClientMaxBodySize: '30mb',
    // Answers can take a while (search, model call, quote check). The default is 30 s.
    proxyTimeout: 180_000,
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default nextConfig;
