import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({base:'/',define:{__APP_VERSION__:JSON.stringify('1.6.0-isolated')},build:{outDir:'dist-fixture-947-physical',emptyOutDir:true,rollupOptions:{input:resolve(process.cwd(),'cattle/fixture-947-physical.html')},target:'es2022'}});
