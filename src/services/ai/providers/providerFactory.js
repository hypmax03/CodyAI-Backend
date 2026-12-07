/**
 * AI Provider Factory
 * Central registry that stores validated provider adapters ("gemini", "openai", "anthropic")
 * and returns the requested adapter cleanly without exposing provider internals to callers.
 */
const AppError = require('../../../utils/AppError');
const { getProviderDefinition } = require('./providerRegistry');
const { assertValidProviderAdapter } = require('./aiProvider.interface');

// Holds concrete provider adapters keyed by providerId ("gemini", "openai", "anthropic").
const adapterRegistry = new Map();

/**
 * Register a concrete provider adapter after validating it implements the full interface.
 *
 * @param {object} adapter - Concrete provider module matching aiProvider.interface.js.
 * @returns {object} The registered adapter.
 */
const registerProvider = (adapter) => {
  assertValidProviderAdapter(adapter);
  adapterRegistry.set(adapter.providerId, adapter);
  return adapter;
};

/**
 * Check whether an adapter for the given provider ID has been registered.
 *
 * @param {string} providerId - Provider identifier.
 * @returns {boolean} True if an adapter is currently registered.
 */
const hasProvider = (providerId) => {
  const normalized = String(providerId || '').trim().toLowerCase();
  return adapterRegistry.has(normalized);
};

/**
 * Return the concrete provider adapter for a supported provider ID.
 * Distinguishes unsupported IDs (400) from valid providers whose adapter isn't wired yet (501).
 *
 * @param {string} providerId - Provider identifier ("gemini", "openai", "anthropic").
 * @returns {object} Validated provider adapter module.
 */
const getProvider = (providerId) => {
  const definition = getProviderDefinition(providerId);
  const adapter = adapterRegistry.get(definition.id);

  if (!adapter) {
    throw new AppError(
      `AI provider "${definition.displayName}" adapter is not initialized yet.`,
      501,
      'PROVIDER_NOT_IMPLEMENTED'
    );
  }

  return adapter;
};

/**
 * List IDs of all provider adapters currently registered in memory.
 *
 * @returns {string[]} Registered provider IDs.
 */
const listRegisteredProviders = () => Array.from(adapterRegistry.keys());

/**
 * Remove a registered provider adapter (used primarily during isolated unit testing).
 *
 * @param {string} providerId - Provider identifier to unregister.
 */
const unregisterProvider = (providerId) => {
  const normalized = String(providerId || '').trim().toLowerCase();
  adapterRegistry.delete(normalized);
};

module.exports = {
  registerProvider,
  hasProvider,
  getProvider,
  listRegisteredProviders,
  unregisterProvider,
};
