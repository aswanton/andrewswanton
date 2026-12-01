// @ts-check
import { defineConfig } from 'astro/config';

// Fully static output: Cloudflare Pages serves it for free with no Functions involved.
export default defineConfig({
  site: 'https://andrewswanton.com',
});
