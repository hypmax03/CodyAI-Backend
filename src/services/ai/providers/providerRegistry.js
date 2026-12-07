/**
 * AI Provider Capability & Model Registry
 * Central catalog describing all supported AI providers (Google Gemini, OpenAI,
 * Anthropic Claude), their available models, context windows, and supported features.
 * Why: Keeping model metadata in one place stops agents and routes from hardcoding
 * Gemini-only model names and allows accurate capability checks before executing runs.
 */
const AppError = require('../../../utils/AppError');

const PROVIDER_IDS = ['gemini', 'openai', 'anthropic'];

/**
 * Authoritative metadata for supported AI providers and their curated models.
 * Note: Never stores secrets or API keys—only public capability metadata.
 */
const PROVIDER_CATALOG = {
  gemini: {
    id: 'gemini',
    displayName: 'Google Gemini',
    sdkPackage: '@google/genai',
    defaultModel: 'gemini-2.5-flash',
    capabilities: {
      textGeneration: true,
      structuredOutput: true,
      streaming: true,
      tokenUsage: true,
    },
    models: [
      {
        id: 'gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        contextWindow: 1048576,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'gemini-2.5-pro',
        name: 'Gemini 2.5 Pro',
        contextWindow: 1048576,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'gemini-2.0-flash',
        name: 'Gemini 2.0 Flash',
        contextWindow: 1048576,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
    ],
  },
  openai: {
    id: 'openai',
    displayName: 'OpenAI',
    sdkPackage: 'openai',
    defaultModel: 'gpt-4o-mini',
    capabilities: {
      textGeneration: true,
      structuredOutput: true,
      streaming: true,
      tokenUsage: true,
    },
    models: [
      {
        id: 'gpt-4o-mini',
        name: 'GPT-4o Mini',
        contextWindow: 128000,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'gpt-4o',
        name: 'GPT-4o',
        contextWindow: 128000,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'gpt-4.1-mini',
        name: 'GPT-4.1 Mini',
        contextWindow: 1047576,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'gpt-4.1',
        name: 'GPT-4.1',
        contextWindow: 1047576,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
    ],
  },
  anthropic: {
    id: 'anthropic',
    displayName: 'Anthropic Claude',
    sdkPackage: '@anthropic-ai/sdk',
    defaultModel: 'claude-3-7-sonnet-latest',
    capabilities: {
      textGeneration: true,
      structuredOutput: true,
      streaming: true,
      tokenUsage: true,
    },
    models: [
      {
        id: 'claude-3-7-sonnet-latest',
        name: 'Claude 3.7 Sonnet',
        contextWindow: 200000,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'claude-3-5-haiku-latest',
        name: 'Claude 3.5 Haiku',
        contextWindow: 200000,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
      {
        id: 'claude-sonnet-4-20250514',
        name: 'Claude Sonnet 4',
        contextWindow: 200000,
        supportsStructuredOutput: true,
        supportsStreaming: true,
      },
    ],
  },
};

/**
 * Return the full public list of supported AI providers and their capabilities/models.
 *
 * @returns {Array<object>} Array of provider catalog definitions.
 */
const listSupportedProviders = () =>
  PROVIDER_IDS.map((providerId) => PROVIDER_CATALOG[providerId]);

/**
 * Look up one provider definition by ID or throw a clean 400 error if invalid.
 *
 * @param {string} providerId - Provider identifier ("gemini", "openai", or "anthropic").
 * @returns {object} Provider catalog metadata.
 */
const getProviderDefinition = (providerId) => {
  const normalized = String(providerId || '').trim().toLowerCase();
  const definition = PROVIDER_CATALOG[normalized];

  if (!definition) {
    throw new AppError(
      `Unsupported AI provider "${providerId}". Supported providers: ${PROVIDER_IDS.join(', ')}.`,
      400,
      'UNSUPPORTED_PROVIDER'
    );
  }

  return definition;
};

/**
 * Check whether a model ID is listed under a given supported provider.
 *
 * @param {string} providerId - Provider identifier.
 * @param {string} modelId - Model identifier.
 * @returns {boolean} True if the model exists in that provider's curated catalog.
 */
const isModelSupportedByProvider = (providerId, modelId) => {
  const definition = getProviderDefinition(providerId);
  return definition.models.some((model) => model.id === modelId);
};

/**
 * Retrieve capability metadata for a specific model under a provider (or fallback to its default).
 * Throws 400 UNSUPPORTED_MODEL if an explicit modelId does not belong to that provider.
 *
 * @param {string} providerId - Provider identifier.
 * @param {string} [modelId] - Optional specific model ID.
 * @returns {object} Matched model descriptor including contextWindow and feature flags.
 */
const getModelMetadata = (providerId, modelId) => {
  const definition = getProviderDefinition(providerId);
  const targetModelId =
    modelId && String(modelId).trim()
      ? String(modelId).trim()
      : definition.defaultModel;

  const model = definition.models.find((item) => item.id === targetModelId);
  if (!model) {
    throw new AppError(
      `Model "${targetModelId}" is not supported for provider "${definition.displayName}".`,
      400,
      'UNSUPPORTED_MODEL'
    );
  }

  return model;
};

/**
 * Verify that the chosen provider & model support every capability required by the caller
 * (such as structured JSON output or response streaming).
 *
 * @param {string} providerId - Provider identifier.
 * @param {string} [modelId] - Optional target model ID.
 * @param {{ structuredOutput?: boolean, streaming?: boolean }} [requiredCapabilities]
 * @returns {object} Verified model metadata if all checks pass.
 */
const assertProviderCapabilities = (
  providerId,
  modelId,
  requiredCapabilities = {}
) => {
  const definition = getProviderDefinition(providerId);
  const model = getModelMetadata(providerId, modelId);

  if (
    requiredCapabilities.structuredOutput &&
    (!definition.capabilities.structuredOutput || !model.supportsStructuredOutput)
  ) {
    throw new AppError(
      `Model "${model.id}" (${definition.displayName}) does not support structured JSON output.`,
      400,
      'CAPABILITY_NOT_SUPPORTED'
    );
  }

  if (
    requiredCapabilities.streaming &&
    (!definition.capabilities.streaming || !model.supportsStreaming)
  ) {
    throw new AppError(
      `Model "${model.id}" (${definition.displayName}) does not support streaming.`,
      400,
      'CAPABILITY_NOT_SUPPORTED'
    );
  }

  return model;
};

module.exports = {
  PROVIDER_IDS,
  PROVIDER_CATALOG,
  listSupportedProviders,
  getProviderDefinition,
  isModelSupportedByProvider,
  getModelMetadata,
  assertProviderCapabilities,
};
