import { defineConfig } from 'vite';

// 后台 Service Worker：ESM，单文件
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome110',
    minify: 'esbuild',
    lib: {
      entry: 'src/background/sw.ts',
      formats: ['es'],
      fileName: () => 'background.js',
    },
  },
});
