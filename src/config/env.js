// Built-in Node.js helper to build reliable file paths across Windows, macOS, and Linux.
const path = require('path');
// Loads key=value pairs from backend/.env into process.env at startup.
const dotenv = require('dotenv');
// Zod validates our environment variables so missing or malformed settings fail loudly early.
const { z } = require('zod');

// Load environment variables from backend/.env relative to this file (backend/src/config/env.js).
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// Define the exact shape and default values expected for backend configuration.
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  FRONTEND_URL: z.string().default('http://localhost:3000'),
  MONGODB_URI: z.string().trim().optional().default(''),
  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-2.5-flash'),
  // JWT_SECRET signs login tokens; optional at boot so /api/health works, enforced by auth service.
  JWT_SECRET: z.string().trim().optional().default(''),
  JWT_EXPIRES_IN: z.string().trim().min(1).default('7d'),
});

// Validate process.env without throwing an uncaught exception so we can log readable field errors.
const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const raw = parsed.data;

// Convert comma-separated FRONTEND_URL into an array of allowed CORS origins.
const corsOrigins = raw.FRONTEND_URL.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// Export one centralized, read-only config object so other files never read process.env directly.
module.exports = {
  nodeEnv: raw.NODE_ENV,
  port: raw.PORT,
  corsOrigins,
  mongodbUri: raw.MONGODB_URI,
  geminiApiKey: raw.GEMINI_API_KEY,
  geminiModel: raw.GEMINI_MODEL,
  jwtSecret: raw.JWT_SECRET,
  jwtExpiresIn: raw.JWT_EXPIRES_IN,
  isProduction: raw.NODE_ENV === 'production',
};
