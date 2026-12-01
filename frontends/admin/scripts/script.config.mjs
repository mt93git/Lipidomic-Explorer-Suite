// vite-node configuration for the one-pass scripts in this folder (sync-clinical-workbook.ts): the "@/" alias of
// tsconfig.json, and "server-only" resolved to its empty server build (these scripts are the server).
import { fileURLToPath } from "node:url";

const config = {
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../src", import.meta.url)),
      "server-only": fileURLToPath(new URL("../node_modules/server-only/empty.js", import.meta.url)),
    },
  },
};

export default config;
