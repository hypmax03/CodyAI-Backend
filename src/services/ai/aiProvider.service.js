/**
 * Unified AI Provider Service
 * Single entry point used by AI agents and orchestration workflows to execute
 * text generation, Zod-validated structured generation, streaming, and connection tests
 * across registered AI providers (defaulting to Google Gemini in Milestone 3).
 */
const {
  listSupportedProviders,
  getProviderDefinition,
  assertProviderCapabilities,
} = require('./providers/providerRegistry');
const {
  registerProvider,
  getProvider,
  hasProvider,
} = require('./providers/providerFactory');
const geminiProvider = require('./providers/gemini.provider');

// Register concrete adapters supported in Milestone 3 cleanly on startup.
registerProvider(geminiProvider);

const DEFAULT_SYSTEM_PROVIDER = 'gemini';

/**
 * Resolve which provider and model should execute a call, validating capabilities first.
 * Later milestones layer user credentials, agent overrides, and authorized fallback here.
 *
 * @param {object} options - Call parameters ({ provider, model, ... }).
 * @param {{ structuredOutput?: boolean, streaming?: boolean }} [requiredCapabilities]
 * @returns {{ providerId: string, modelId: string, adapter: object }}
 */
const resolveAdapterAndModel = (options = {}, requiredCapabilities = {}) => {
  const providerId = options.provider || DEFAULT_SYSTEM_PROVIDER;
  const definition = getProviderDefinition(providerId);
  const modelMeta = assertProviderCapabilities(
    definition.id,
    options.model || definition.defaultModel,
    requiredCapabilities
  );
  const adapter = getProvider(definition.id);

  return {
    providerId: definition.id,
    modelId: modelMeta.id,
    adapter,
  };
};

/**
 * Execute plain-text generation through the resolved unified AI provider.
 *
 * @param {object} options - Standard generation parameters plus optional `provider`.
 * @returns {Promise<object>} Normalized provider response.
 */
const generateText = async (options) => {
  const { modelId, adapter } = resolveAdapterAndModel(options);
  return adapter.generateText({
    ...options,
    model: modelId,
  });
};

/**
 * Execute Zod-validated structured JSON generation through the resolved unified AI provider.
 *
 * @param {object} options - Prompt options including `schema` plus optional `provider`.
 * @returns {Promise<object>} Normalized structured provider response.
 */
const generateStructured = async (options) => {
  const { modelId, adapter } = resolveAdapterAndModel(options, {
    structuredOutput: true,
  });
  return adapter.generateStructured({
    ...options,
    model: modelId,
  });
};

/**
 * Execute streaming text generation through the resolved unified AI provider.
 *
 * @param {object} options - Prompt options including `onChunk` plus optional `provider`.
 * @returns {Promise<object>} Normalized final text response.
 */
const streamText = async (options) => {
  const { modelId, adapter } = resolveAdapterAndModel(options, {
    streaming: true,
  });
  return adapter.streamText({
    ...options,
    model: modelId,
  });
};

/**
 * Run a safe connectivity test against a requested AI provider without crashing on missing keys.
 *
 * @param {object} params
 * @param {string} [params.provider='gemini'] - Target provider ID.
 * @param {string} [params.apiKey] - Optional user key override to test.
 * @param {string} [params.model] - Optional model ID to test.
 * @returns {Promise<object>} Normalized provider connection test result.
 */
const testProviderConnection = async ({
  provider = DEFAULT_SYSTEM_PROVIDER,
  apiKey,
  model,
} = {}) => {
  const { modelId, adapter } = resolveAdapterAndModel({ provider, model });
  return adapter.testConnection({ apiKey, model: modelId });
};

/**
 * Summarize public provider catalog availability without exposing any API secrets.
 *
 * @returns {Array<object>} Public metadata and adapter readiness per provider.
 */
const getProvidersSummary = () =>
  listSupportedProviders().map((provider) => ({
    ...provider,
    adapterReady: hasProvider(provider.id),
  }));

module.exports = {
  DEFAULT_SYSTEM_PROVIDER,
  resolveAdapterAndModel,
  generateText,
  generateStructured,
  streamText,
  testProviderConnection,
  getProvidersSummary,
};
