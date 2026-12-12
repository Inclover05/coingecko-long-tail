import { defineConfig } from '@playwright/test';

const offline = { COINGECKO_API_KEY: '', UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', JUPITER_API_KEY: '' };

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:3190' },
  webServer: [{
    command: 'npm run start -- --hostname 127.0.0.1 --port 3190',
    url: 'http://127.0.0.1:3190',
    env: { ...offline, EXITDEPTH_AGREEMENT_VERSION: '' },
  }, {
    command: 'npm run start -- --hostname 127.0.0.1 --port 3191',
    url: 'http://127.0.0.1:3191',
    env: { ...offline, EXITDEPTH_AGREEMENT_VERSION: 'synthetic-e2e', RATE_LIMIT_SALT: 'offline-agreement-test' },
  }],
});
