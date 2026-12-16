import type { NextConfig } from 'next';
import { BLOG_POST_SLUGS, blogPostCanonicalPath } from './lib/blog-post-slugs';

/** Control plane origin for /api/raft/* rewrites (no trailing slash). */
const RAFT_CP_URL = (process.env.RAFT_CP_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');

const nextConfig: NextConfig = {
  /** Dev-only: webpack’s default eval-based source maps trip Chrome Issues (“CSP blocks eval”) even when your HTML sends no CSP. This keeps maps without `eval()`. */
  webpack: (config, { dev, isServer }) => {
    if (dev && !isServer) {
      config.devtool = 'cheap-module-source-map';
    }
    return config;
  },
  outputFileTracingIncludes: {
    '/api/chat/widget/route': ['./assistant/chat-widget.js'],
    '/api/chat/route': ['./lib/assistant-system-prompt.txt', './src/**/*'],
  },
  /**
   * Static wiki routes use mirrored `.html` in `public/` (no root `app/page.tsx`).
   * - `/` → `/index.html`
   * - `/blog` and `/blog/` → `/blog/index.html` (otherwise `/blog` hits the App Router and 404s)
   * - `/blog/<slug>` → `/blog/<slug>.html` (clean post URLs; `.html` bookmarks 308 in middleware)
   *
   * Keep `/` rewrite here rather than middleware to avoid `/` vs `/index.html` redirect-loop regressions.
   */
  async rewrites() {
    const blogPostRewrites = BLOG_POST_SLUGS.map((slug) => ({
      source: blogPostCanonicalPath(slug),
      destination: `/blog/${slug}.html`,
    }));

    /**
     * Agents that ask for markdown (`Accept: text/markdown`) get the generated `.md` copy of the
     * same page (see `scripts/build-agent-files.mjs`). Browsers never send that type, so they
     * fall through to the html rewrites below. Each `.md` is also reachable by its own URL.
     */
    const wantsMarkdown = [{ type: 'header' as const, key: 'accept', value: '.*text/markdown.*' }];
    const markdownRewrites = [
      { source: '/', has: wantsMarkdown, destination: '/index.md' },
      { source: '/blog', has: wantsMarkdown, destination: '/blog.md' },
      ...BLOG_POST_SLUGS.map((slug) => ({
        source: blogPostCanonicalPath(slug),
        has: wantsMarkdown,
        destination: `/blog/${slug}.md`,
      })),
    ];

    return {
      beforeFiles: [
        ...markdownRewrites,
        { source: '/', destination: '/index.html' },
        { source: '/blog', destination: '/blog/index.html' },
        { source: '/blog/', destination: '/blog/index.html' },
        ...blogPostRewrites,
      ],
      // Proxy chaos API + SSE to the hosted (or local) kill-my-cluster control plane.
      afterFiles: [
        {
          source: '/api/raft/:path*',
          destination: `${RAFT_CP_URL}/api/:path*`,
        },
      ],
    };
  },
  /** Blog post legacy bookmarks → clean `/blog/<slug>` (see `lib/blog-post-slugs.ts`). */
  async redirects() {
    const blogRedirects = BLOG_POST_SLUGS.flatMap((slug) => {
      const canonical = blogPostCanonicalPath(slug);
      return [
        { source: `/blog/${slug}.html`, destination: canonical, permanent: true },
        { source: `/${slug}.html`, destination: canonical, permanent: true },
        { source: `/${slug}`, destination: canonical, permanent: true },
        { source: `/writing/${slug}`, destination: canonical, permanent: true },
      ];
    });

    /** Guessable résumé paths. Temporary on purpose: the PDF filename may change. */
    const resumeRedirects = ['/resume', '/resume.pdf', '/cv', '/cv.pdf'].map((source) => ({
      source,
      destination: '/docs/Anush_Sonone_Resume_2028_Current.pdf',
      permanent: false,
    }));

    return [
      ...blogRedirects,
      ...resumeRedirects,
      { source: '/favicon.ico', destination: '/favicon.svg', permanent: false },
      { source: '/rss.xml', destination: '/feed.xml', permanent: true },
      { source: '/atom.xml', destination: '/feed.xml', permanent: true },
      { source: '/public/about/:file', destination: '/about/:file', permanent: true },
    ];
  },
  async headers() {
    /** Pages that answer in html or markdown depending on `Accept` must say so to caches. */
    const negotiated = ['/', '/blog', ...BLOG_POST_SLUGS.map((slug) => blogPostCanonicalPath(slug))];
    return [
      ...negotiated.map((source) => ({ source, headers: [{ key: 'Vary', value: 'Accept' }] })),
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
