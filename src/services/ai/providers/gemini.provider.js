/**
 * Google Gemini Provider Adapter
 * Adapts CodyAI's existing Gemini service (@google/genai) to implement the unified
 * aiProvider.interface.js contract cleanly without breaking any existing Gemini logic.
 */
const env = require('../../../config/env');
const geminiService = require('../gemini.service');
const { getProviderDefinition } = require('./providerRegistry');
const {
  normalizeUsage,
  validateNormalizedResponse,
  providerConnectionResultSchema,
} = require('./aiProvider.interface');

const PROVIDER_ID = 'gemini';

/**
 * Convert Gemini SDK `usageMetadata` fields into our unified usage format.
 *
 * @param {object|null} usageMetadata - Raw metadata returned by @google/genai.
 * @returns {{ inputTokens: number|null, outputTokens: number|null, totalTokens: number|null, available: boolean }}
 */
const mapGeminiUsage = (usageMetadata) => {
  if (!usageMetadata) {
    return normalizeUsage(null);
  }

  return normalizeUsage({
    inputTokens: usageMetadata.promptTokenCount ?? null,
    outputTokens: usageMetadata.candidatesTokenCount ?? null,
    totalTokens: usageMetadata.totalTokenCount ?? null,
  });
};

/**
 * Return Gemini provider capabilities from the shared registry.
 *
 * @returns {object} Capability flags supported by Gemini.
 */
const getCapabilities = () => getProviderDefinition(PROVIDER_ID).capabilities;

/**
 * Generate plain text through Gemini and normalize output & token metrics.
 *
 * @param {object} options - Standard provider text-generation parameters.
 * @returns {Promise<object>} Normalized text response validated with Zod.
 */
const generateText = async (options) => {
  const startedAt = Date.now();
  const result = await geminiService.generateText(options);

  return validateNormalizedResponse({
    provider: PROVIDER_ID,
    model: result.model,
    content: result.text,
    usage: mapGeminiUsage(result.usageMetadata),
    finishReason: result.finishReason || 'stop',
    durationMs: Date.now() - startedAt,
  });
};

/**
 * Generate Zod-validated structured JSON output through Gemini.
 *
 * @param {object} options - Prompt options including `schema` for Zod validation.
 * @returns {Promise<object>} Normalized structured response validated with Zod.
 */
const generateStructured = async (options) => {
  const startedAt = Date.now();
  const result = await geminiService.generateStructured(options);

  return validateNormalizedResponse(
    {
      provider: PROVIDER_ID,
      model: result.model,
      content: result.rawText || JSON.stringify(result.data),
      data: result.data,
      usage: mapGeminiUsage(result.usageMetadata),
      finishReason: result.finishReason || 'stop',
      durationMs: Date.now() - startedAt,
    },
    { structured: true }
  );
};

/**
 * Stream plain-text chunks from Gemini while normalizing final metadata.
 *
 * @param {object} options - Prompt options plus optional `onChunk(chunkText)` listener.
 * @returns {Promise<object>} Normalized final text response validated with Zod.
 */
const streamText = async (options) => {
  const startedAt = Date.now();
  const result = await geminiService.streamText(options);

  return validateNormalizedResponse({
    provider: PROVIDER_ID,
    model: result.model,
    content: result.text,
    usage: mapGeminiUsage(result.usageMetadata),
    finishReason: result.finishReason || 'stop',
    durationMs: Date.now() - startedAt,
  });
};

/**
 * Verify Gemini configuration and live reachability using either a caller-provided key
 * or the backend GEMINI_API_KEY environment variable.
 *
 * @param {object} [params]
 * @param {string} [params.apiKey] - Optional user API key override.
 * @param {string} [params.model] - Optional model ID to test.
 * @returns {Promise<object>} Normalized connection test result.
 */
const testConnection = async ({ apiKey, model } = {}) => {
  const targetModel = model || env.geminiModel || 'gemini-2.5-flash';
  const hasKey = Boolean(
    (typeof apiKey === 'string' && apiKey.trim()) || env.geminiApiKey
  );

  if (!hasKey) {
    return providerConnectionResultSchema.parse({
      provider: PROVIDER_ID,
      available: false,
      configured: false,
      model: targetModel,
      latencyMs: null,
      message: 'Google Gemini API key is not configured.',
    });
  }

  const startedAt = Date.now();
  try {
    await geminiService.generateText({
      prompt: 'Reply with OK.',
      model: targetModel,
      maxOutputTokens: 16,
      temperature: 0,
      timeoutMs: 10000,
      maxRetries: 0,
      apiKey,
    });

    return providerConnectionResultSchema.parse({
      provider: PROVIDER_ID,
      available: true,
      configured: true,
      model: targetModel,
      latencyMs: Date.now() - startedAt,
      message: `Connected cleanly to Google Gemini (${targetModel}).`,
    });
  } catch (error) {
    return providerConnectionResultSchema.parse({
      provider: PROVIDER_ID,
      available: false,
      configured: true,
      model: targetModel,
      latencyMs: Date.now() - startedAt,
      message: error?.message || 'Unable to verify Google Gemini connection.',
    });
  }
};

module.exports = {
  providerId: PROVIDER_ID,
  getCapabilities,
  generateText,
  generateStructured,
  streamText,
  testConnection,
};
