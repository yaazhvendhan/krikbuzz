import 'dotenv/config';
import { z } from 'zod';

const optionalNonEmptyString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().min(1).optional(),
);

const optionalCsvList = z.preprocess(
  (v) => {
    if (typeof v !== 'string') {
      return [];
    }
    return v
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  },
  z.array(z.string().min(1)),
);

const optionalProvider = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.enum(['groq', 'gemini', 'openai', 'openrouter']).optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_ORIGIN: z.string().url().default('http://localhost:4000'),
  DATABASE_URL: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').optional(),
  JWT_EXPIRES_IN: z.string().min(1).default('7d'),
  SEED_ADMIN_EMAIL: z.string().trim().toLowerCase().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(6).optional(),
  SEED_FAN_EMAIL: z.string().trim().toLowerCase().email().optional(),
  SEED_FAN_PASSWORD: z.string().min(6).optional(),
  DEMO_SIMULATOR_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  DEMO_BALL_INTERVAL_MS: z.coerce.number().int().min(500).default(3000),
  DEMO_CYCLE_PAUSE_MS: z.coerce.number().int().min(0).default(6000),
  LLM_PROVIDER: z.enum(['groq', 'gemini', 'openai', 'openrouter']).default('groq'),
  LLM_API_KEY: optionalNonEmptyString,
  LLM_MODEL_FAST: z.string().min(1).default('openai/gpt-oss-20b'),
  LLM_MODEL_ASK: z.string().min(1).default('openai/gpt-oss-120b'),
  LLM_FALLBACK_MODELS: optionalCsvList,
  LLM_FALLBACK_PROVIDER: optionalProvider,
  LLM_FALLBACK_API_KEY: optionalNonEmptyString,
  LLM_FALLBACK_MODEL: optionalNonEmptyString,
  LLM_TIMEOUT_MS: z.coerce.number().int().min(200).max(10000).default(1500),
  VAPID_SUBJECT: z.string().min(1).default('mailto:admin@krikbuzz.live'),
  VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  WEB_DIST_DIR: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
