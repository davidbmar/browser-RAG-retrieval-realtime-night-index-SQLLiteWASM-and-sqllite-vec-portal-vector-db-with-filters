import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: {
    // Do NOT exclude @xenova/transformers — Vite's pre-bundler must
    // convert onnxruntime-web's webpack CJS into proper ESM.
  },
  build: {
    target: 'esnext',
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
});
