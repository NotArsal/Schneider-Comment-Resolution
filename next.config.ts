import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV === 'development';
// Everything comes from this server. Next.js needs inline scripts; its dev tools also need eval.
const csp = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
  `connect-src 'self'${dev ? ' ws:' : ''}`, "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  serverExternalPackages: ['pg', 'exceljs', 'unpdf', '@huggingface/transformers', 'onnxruntime-node', '@aws-sdk/client-s3', '@aws-sdk/client-sqs', '@aws-sdk/client-eventbridge', '@aws-sdk/client-bedrock-runtime', 'tesseract.js', 'sharp'],
  poweredByHeader: false,
  devIndicators: false,
  // The Activity page took over the Inbox: same notifications, same buttons. Old links and bookmarks still arrive.
  async redirects() {
    return [{ source: '/inbox', destination: '/activity', permanent: false }];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: csp },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'same-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    }];
  },
};
export default config;
