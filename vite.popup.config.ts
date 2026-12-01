import { defineConfig } from 'vite';

// 扩展弹窗：原生 TS 单文件 IIFE；HTML 由打包脚本复制
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome110',
    minify: 'esbuild',
    lib: {
      entry: 'src/popup/main.ts',
      name: 'AIDecisionNotesPopup',
      formats: ['iife'],
      fileName: () => 'popup.js',
    },
  },
});
