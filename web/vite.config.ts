import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// The built page may load only its own files, so the demo cannot send anything anywhere.
// Not while developing, because Vite adds scripts and styles to the page itself.
const contentPolicy: Plugin = {
  name: 'content-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: "default-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'" },
      injectTo: 'head-prepend',
    },
  ],
};

export default defineConfig({
  // Relative addresses, so that the built files work in any folder of any host.
  base: './',
  plugins: [react(), contentPolicy],
  build: { assetsInlineLimit: 0 },
  test: { environment: 'jsdom', include: ['tests/**/*.test.{ts,tsx}'] },
});
