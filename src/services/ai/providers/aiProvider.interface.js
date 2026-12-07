/**
 * Unified AI Provider Interface & Zod Normalization Contracts
 * Defines:
 * 1. The exact method contract every provider adapter (Gemini, OpenAI, Anthropic) must implement.
 * 2. Zod schemas validating normalized text, structured, and usage outputs.
 * 3. Helper utilities that convert provider-specific usage/responses into one predictable format.
 */
const { z } = require('zod');
const AppError = require('../../../utils/AppError');
const { PROVIDER_IDS } = require('./providerRegistry');

const REQUIRED_ADAPTER_METHODS = [
  'getCapabilities',
  'generateText',
  'generateStructured',
  'streamText',
  'testConnection',
];

/**
 * Normalized token usage contract across Gemini, OpenAI, and Anthropic.
 * Critical rule: Missing usage values remain null (with available=false); never invent numbers.
 */
const normalizedUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  available: z.boolean(),
});

/**
 * Normalized plain-text generation response returned by every provider adapter.
 */
const normalizedTextResponseSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  model: z.string().trim().min(1),
  content: z.string(),
  usage: normalizedUsageSchema,
  finishReason: z.string().trim().min(1),
  durationMs: z.number().nonnegative(),
});

/**
 * Normalized structured-output response extending text output with Zod-parsed `data`.
 */
const normalizedStructuredResponseSchema = normalizedTextResponseSchema.extend({
  data: z.unknown(),
});

/**
 * Normalized health/test-connection response for testing provider API keys safely.
 */
const providerConnectionResultSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  available: z.boolean(),
  configured: z.boolean(),
  model: z.string().trim().min(1),
  latencyMs: z.number().nonnegative().nullable(),
  message: z.string().trim().min(1),
});

/**
 * Normalize token counts reported by any provider SDK.
 * Distinguishes genuinely reported usage from missing/unavailable counts without guessing.
 *
 * @param {object|null|undefined} rawUsage - Raw input/output/total counts from an adapter.
 * @returns {{ inputTokens: number|null, outputTokens: number|null, totalTokens: number|null, available: boolean }}
 */
const normalizeUsage = (rawUsage) => {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      available: false,
    };
  }

  const inputTokens =
    typeof rawUsage.inputTokens === 'number' && Number.isFinite(rawUsage.inputTokens)
      ? rawUsage.inputTokens
      : null;
  const outputTokens =
    typeof rawUsage.outputTokens === 'number' && Number.isFinite(rawUsage.outputTokens)
      ? rawUsage.outputTokens
      : null;

  let totalTokens =
    typeof rawUsage.totalTokens === 'number' && Number.isFinite(rawUsage.totalTokens)
      ? rawUsage.totalTokens
      : null;

  if (totalTokens === null && inputTokens !== null && outputTokens !== null) {
    totalTokens = inputTokens + outputTokens;
  }

  const available =
    inputTokens !== null || outputTokens !== null || totalTokens !== null;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    available,
  };
};

/**
 * Verify that a concrete provider adapter object exposes every required interface method
 * and valid providerId before registering it into providerFactory.
 *
 * @param {object} adapter - Candidate provider adapter module.
 */
const assertValidProviderAdapter = (adapter) => {
  if (!adapter || typeof adapter !== 'object') {
    throw new AppError(
      'Provider adapter must be an object.',
      500,
      'INVALID_PROVIDER_ADAPTER'
    );
  }

  if (!PROVIDER_IDS.includes(adapter.providerId)) {
    throw new AppError(
      `Provider adapter has unsupported providerId "${adapter.providerId}".`,
      500,
      'INVALID_PROVIDER_ADAPTER'
    );
  }

  for (const methodName of REQUIRED_ADAPTER_METHODS) {
    if (typeof adapter[methodName] !== 'function') {
      throw new AppError(
        `Provider adapter "${adapter.providerId}" is missing required method "${methodName}()".`,
        500,
        'INVALID_PROVIDER_ADAPTER'
      );
    }
  }
};

/**
 * Validate an adapter's returned payload against our normalized Zod contract.
 * Why: Prevents upstream provider SDK updates or bugs from passing malformed shapes to agents.
 *
 * @param {object} rawResult - Normalized response candidate returned by an adapter.
 * @param {{ structured?: boolean }} [options]
 * @returns {object} Zod-validated response object.
 */
const validateNormalizedResponse = (rawResult, { structured = false } = {}) => {
  const schema = structured
    ? normalizedStructuredResponseSchema
    : normalizedTextResponseSchema;

  const parsed = schema.safeParse(rawResult);
  if (!parsed.success) {
    throw new AppError(
      'AI provider returned a malformed normalized response payload.',
      502,
      'PROVIDER_RESPONSE_INVALID',
      parsed.error.flatten().fieldErrors
    );
  }

  return parsed.data;
};

module.exports = {
  REQUIRED_ADAPTER_METHODS,
  normalizedUsageSchema,
  normalizedTextResponseSchema,
  normalizedStructuredResponseSchema,
  providerConnectionResultSchema,
  normalizeUsage,
  assertValidProviderAdapter,
  validateNormalizedResponse,
};
