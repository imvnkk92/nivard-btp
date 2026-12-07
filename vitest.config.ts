import { defineConfig } from 'vitest/config';
// Tests serveur : exécutés séquentiellement (base de test partagée)
export default defineConfig({ test: { root: '.', include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 20000 } });
