import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// Explicit separate output; normal vite build remains unchanged.
export default defineConfig({
  base:'/',plugins:[react()],
  build:{outDir:'dist-shadow-trial',emptyOutDir:true,rollupOptions:{input:'shadow-trial.html'}},
});
