import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 内容脚本：单个 IIFE 文件，React 与样式全部内联，避免额外 chunk / CSS 文件
export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome110',
    cssCodeSplit: false,
    minify: 'esbuild',
    lib: {
      entry: 'src/content/main.tsx',
      name: 'AIDecisionNotes',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
    rollupOptions: {
      output: {
        extend: true,
        inlineDynamicImports: true,
      },
    },
  },
});
