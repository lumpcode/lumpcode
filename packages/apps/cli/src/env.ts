type Env = 'dev' | 'prod';

// Try to import build-time generated values, fall back to process.env for development
let envValue: string;
let apiUrl: string;

try {
  // Optional build-time generated module (injected by scripts/build.js); CJS require keeps ncc's try/catch fallback intact.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const generated = require('./generated-env');
  envValue = generated.BUILD_ENV || '';
  apiUrl = generated.BUILD_API_URL || '';
} catch {
  // Fallback for development (when running without build)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { config } = require('dotenv');
  config({ quiet: true });
  envValue = process.env.ENV?.toString() || '';
  apiUrl = process.env.API_URL?.toString() || '';
}

export const env = {
  env: (['dev', 'prod'].includes(envValue) ? envValue : 'dev') as Env,
  apiUrl,
};
