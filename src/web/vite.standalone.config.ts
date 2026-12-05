import { defineConfig } from 'vite';
import web from './vite.config';

export default defineConfig({
  ...web,
  envDir: false,
  define: { 'import.meta.env.VITE_STANDALONE_DEMO': JSON.stringify('true') },
  build: {
    outDir: '../../.tmp/standalone-dist',
    emptyOutDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    modulePreload: false,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, name: 'TeamKnowledgeDemo' } },
  },
});
