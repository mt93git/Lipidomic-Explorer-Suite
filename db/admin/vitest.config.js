import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// clinical_wrong_patient.test.js reads a workbook with the Admin app's own pure reader (frontends/admin/src/lib/
// clinical-sheet.ts) before it reaches the database: its "@/" imports resolve to the app's src, as in the app.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../../frontends/admin/src', import.meta.url)) } },
});
