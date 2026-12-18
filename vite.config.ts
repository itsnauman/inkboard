import { defineConfig, loadEnv, type Plugin } from 'vite';

/**
 * Development only: lets the reader page running on the dev server use the
 * OpenRouter key from .env without the key ever being written into a bundle.
 * The extension itself takes its key from the settings dialog.
 */
function devKey(): Plugin {
  return {
    name: 'inkboard-dev-key',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/openrouter-key', (req, res) => {
        // Only the dev server's own pages may ask.
        if (req.headers['sec-fetch-site'] !== 'same-origin') {
          res.statusCode = 403;
          return res.end();
        }
        res.setHeader('content-type', 'text/plain');
        res.setHeader('cache-control', 'no-store');
        res.end(loadEnv('development', process.cwd(), '').OPEN_ROUTER_KEY ?? '');
      });
    },
  };
}

// One build produces the whole extension in dist/: the reader page, the service
// worker (at a fixed name, since the manifest refers to it), and everything in
// public/ (manifest, PDF.js and OCR run-time assets).
export default defineConfig({
  base: './',
  plugins: [devKey()],
  // Nothing from .env may be inlined into the bundle.
  envPrefix: 'INKBOARD_PUBLIC_',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    rollupOptions: {
      onwarn(warning, warn) {
        // This extension is entirely client-side. React server boundaries don't apply.
        if (
          warning.code === 'MODULE_LEVEL_DIRECTIVE' &&
          /@astryxdesign\/core\/|lucide-react\//.test(warning.message) &&
          warning.message.includes('use client')
        )
          return;
        warn(warning);
      },
      input: { reader: 'reader.html', 'service-worker': 'src/background/service-worker.ts' },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'service-worker' ? 'service-worker.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
