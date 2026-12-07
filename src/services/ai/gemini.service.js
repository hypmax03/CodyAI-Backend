const { GoogleGenAI } = require('@google/genai');
const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const {
  promptRequestSchema,
  structuredPromptSchema,
} = require('../../validators/ai.validator');

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RETRIES = 2;

let cachedClient = null;
let cachedApiKey = null;

/**
 * Lazily create and cache the GoogleGenAI SDK client for the server key,
 * or instantiate a scoped client when a caller supplies an explicit API key override.
 * Never called at server startup; fails clearly when no key is available.
 *
 * @param {string} [apiKeyOverride] - Optional user-configured decrypted Gemini key.
 * @returns {GoogleGenAI} Configured @google/genai client instance.
 */
const getGeminiClient = (apiKeyOverride) => {
  const effectiveKey =
    typeof apiKeyOverride === 'string' && apiKeyOverride.trim()
      ? apiKeyOverride.trim()
      : env.geminiApiKey;

  if (!effectiveKey) {
    throw new AppError(
      'Gemini AI is not configured. Set GEMINI_API_KEY in backend/.env or configure a key in AI Settings.',
      503,
      'GEMINI_NOT_CONFIGURED'
    );
  }

  if (apiKeyOverride && effectiveKey !== env.geminiApiKey) {
    return new GoogleGenAI({ apiKey: effectiveKey });
  }

  if (!cachedClient || cachedApiKey !== effectiveKey) {
    cachedClient = new GoogleGenAI({ apiKey: effectiveKey });
    cachedApiKey = effectiveKey;
  }

  return cachedClient;
};

/**
 * Normalize errors thrown by the @google/genai SDK into clean AppError instances.
 */
const mapGeminiError = (error) => {
  if (error instanceof AppError) {
    return error;
  }

  const rawMessage = error?.message || 'Gemini API request failed.';
  const status = error?.status || error?.statusCode;
  const lower = rawMessage.toLowerCase();

  if (error?.name === 'AbortError' || lower.includes('aborted') || lower.includes('timeout')) {
    return new AppError(
      'Gemini API request timed out before completing.',
      504,
      'GEMINI_TIMEOUT'
    );
  }

  if (
    status === 429 ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit')
  ) {
    return new AppError(
      'Gemini API quota or rate limit exceeded. Please retry later or verify your billing/quota limits.',
      429,
      'GEMINI_QUOTA_EXCEEDED'
    );
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api key') ||
    lower.includes('permission_denied')
  ) {
    return new AppError(
      'Gemini API authentication failed. Verify that GEMINI_API_KEY is valid.',
      401,
      'GEMINI_AUTH_ERROR'
    );
  }

  if (status === 404 || lower.includes('not found')) {
    return new AppError(
      `Configured Gemini model "${env.geminiModel}" was not found or is unavailable.`,
      404,
      'GEMINI_MODEL_NOT_FOUND'
    );
  }

  logger.error('Unexpected Gemini API error', {
    status,
    message: rawMessage,
  });

  return new AppError(
    'Failed to generate response from Gemini AI.',
    502,
    'GEMINI_UPSTREAM_ERROR'
  );
};

/**
 * Decide whether a failed Gemini call is temporary and safe to retry.
 * Only rate limits (429), upstream server glitches (502), and timeouts (504) are retried.
 * Auth errors (401) or missing-key errors (503) fail immediately.
 *
 * @param {AppError} mappedError - Normalized error returned by mapGeminiError().
 * @returns {boolean} True if retrying could succeed.
 */
const isRetryableError = (mappedError) =>
  mappedError.code === 'GEMINI_QUOTA_EXCEEDED' ||
  mappedError.code === 'GEMINI_UPSTREAM_ERROR' ||
  mappedError.code === 'GEMINI_TIMEOUT';

/**
 * Pause execution asynchronously for a given number of milliseconds before retrying.
 *
 * @param {number} ms - Wait duration in milliseconds.
 * @returns {Promise<void>}
 */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Build the request payload expected by the @google/genai SDK.
 * Keeps optional fields out of config unless the caller provided them.
 *
 * @param {object} options - Validated prompt parameters.
 * @param {AbortSignal} [abortSignal] - Signal used to cancel the HTTP call on timeout.
 * @returns {object} Parameters for client.models.generateContent().
 */
const buildGenerateParams = (
  {
    prompt,
    systemInstruction,
    model,
    temperature,
    maxOutputTokens,
    responseMimeType,
  },
  abortSignal
) => {
  const config = {};

  if (systemInstruction) {
    config.systemInstruction = systemInstruction;
  }
  if (temperature !== undefined) {
    config.temperature = temperature;
  }
  if (maxOutputTokens !== undefined) {
    config.maxOutputTokens = maxOutputTokens;
  }
  if (responseMimeType) {
    config.responseMimeType = responseMimeType;
  }
  if (abortSignal) {
    config.abortSignal = abortSignal;
  }

  return {
    model: model || env.geminiModel,
    contents: prompt,
    ...(Object.keys(config).length > 0 ? { config } : {}),
  };
};

/**
 * Extract a readable lowercase finishReason string from a Gemini generateContent response.
 *
 * @param {object} response - Raw SDK response from client.models.generateContent().
 * @returns {string} Normalized finish reason label.
 */
const extractFinishReason = (response) => {
  const raw = response?.candidates?.[0]?.finishReason;
  return raw ? String(raw).toLowerCase() : 'stop';
};

/**
 * Execute a Gemini generateContent call with a timeout, optional external cancellation signal,
 * and exponential-backoff retries for transient failures.
 *
 * @param {object} promptOptions - Validated prompt and control settings.
 * @param {AbortSignal} [externalAbortSignal] - Optional signal used by the orchestrator to cancel an in-flight run.
 * @param {{ apiKey?: string }} [authOptions] - Optional per-user API key override.
 * @returns {Promise<{ text: string, model: string, usageMetadata: object|null, finishReason: string }>}
 */
const executeGenerateContent = async (
  promptOptions,
  externalAbortSignal,
  authOptions = {}
) => {
  const client = getGeminiClient(authOptions.apiKey);
  const timeoutMs = promptOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = promptOptions.maxRetries ?? DEFAULT_MAX_RETRIES;

  let lastMappedError;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (externalAbortSignal?.aborted) {
      throw new AppError(
        'AI execution was cancelled before completion.',
        499,
        'GEMINI_CANCELLED'
      );
    }

    // AbortController lets us cancel a slow network request after timeoutMs milliseconds.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const forwardExternalAbort = () => controller.abort();
    if (externalAbortSignal) {
      externalAbortSignal.addEventListener('abort', forwardExternalAbort, { once: true });
    }

    try {
      const params = buildGenerateParams(promptOptions, controller.signal);
      const response = await client.models.generateContent(params);
      const text = response?.text?.trim();

      if (!text) {
        throw new AppError(
          'Gemini AI returned an empty response.',
          502,
          'GEMINI_EMPTY_RESPONSE'
        );
      }

      return {
        text,
        model: params.model,
        usageMetadata: response?.usageMetadata || null,
        finishReason: extractFinishReason(response),
      };
    } catch (error) {
      if (externalAbortSignal?.aborted) {
        throw new AppError(
          'AI execution was cancelled before completion.',
          499,
          'GEMINI_CANCELLED'
        );
      }

      lastMappedError = mapGeminiError(error);

      if (attempt < maxRetries && isRetryableError(lastMappedError)) {
        // Exponential backoff: wait 500ms after first failure, 1000ms after second, etc.
        const backoffMs = 500 * 2 ** attempt;
        logger.warn('Retrying Gemini API call after transient failure', {
          attempt: attempt + 1,
          maxRetries,
          code: lastMappedError.code,
          backoffMs,
        });
        await delay(backoffMs);
        continue;
      }

      throw lastMappedError;
    } finally {
      clearTimeout(timer);
      if (externalAbortSignal) {
        externalAbortSignal.removeEventListener('abort', forwardExternalAbort);
      }
    }
  }

  throw lastMappedError;
};

/**
 * Send a prompt to Gemini and return validated plain-text output plus token usage.
 *
 * @param {object} options - Prompt, optional systemInstruction, model, temperature, abortSignal, etc.
 * @returns {Promise<{ text: string, model: string, usageMetadata: object|null }>}
 */
const generateText = async (options) => {
  const { abortSignal, apiKey, ...rest } = options || {};
  const parsedInput = promptRequestSchema.safeParse(rest);
  if (!parsedInput.success) {
    throw new AppError(
      'Invalid AI prompt parameters.',
      400,
      'INVALID_AI_INPUT',
      parsedInput.error.flatten().fieldErrors
    );
  }

  return executeGenerateContent(parsedInput.data, abortSignal, { apiKey });
};

/**
 * Strip optional markdown code fences (e.g. ```json ... ```) if a model wraps JSON output.
 * Does NOT fix broken JSON—invalid JSON still fails JSON.parse() cleanly.
 *
 * @param {string} rawText - Raw string returned by Gemini.
 * @returns {string} Cleaned JSON candidate string.
 */
const stripJsonCodeFences = (rawText) => {
  const trimmed = rawText.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
};

/**
 * Send a prompt to Gemini requesting JSON output and validate the parsed payload with Zod.
 * Why: AI agents pass structured objects between stages; Zod guarantees Gemini returned
 * every required field with the right type before the next agent uses it.
 *
 * @param {object} options - Prompt options plus a Zod `schema` for the expected JSON output.
 * @returns {Promise<{ data: unknown, model: string, usageMetadata: object|null }>}
 */
const generateStructured = async (options) => {
  const { abortSignal, apiKey, ...rest } = options || {};
  const parsedInput = structuredPromptSchema.safeParse(rest);
  if (!parsedInput.success) {
    throw new AppError(
      'Invalid structured AI prompt parameters.',
      400,
      'INVALID_AI_INPUT',
      parsedInput.error.flatten().fieldErrors
    );
  }

  const { schema, ...promptOptions } = parsedInput.data;
  const result = await executeGenerateContent(
    {
      ...promptOptions,
      responseMimeType: 'application/json',
    },
    abortSignal,
    { apiKey }
  );

  let parsedJson;
  try {
    parsedJson = JSON.parse(stripJsonCodeFences(result.text));
  } catch (_parseError) {
    throw new AppError(
      'Gemini AI response was not valid JSON.',
      502,
      'GEMINI_INVALID_JSON'
    );
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw new AppError(
      'Gemini AI response did not match the expected schema.',
      502,
      'GEMINI_SCHEMA_MISMATCH',
      validated.error.flatten().fieldErrors
    );
  }

  return {
    data: validated.data,
    rawText: result.text,
    model: result.model,
    usageMetadata: result.usageMetadata,
    finishReason: result.finishReason || 'stop',
  };
};

/**
 * Stream plain-text output from Gemini chunk-by-chunk while honoring timeouts and cancellation.
 *
 * @param {object} options - Validated prompt parameters plus optional `onChunk(text)` callback.
 * @returns {Promise<{ text: string, model: string, usageMetadata: object|null, finishReason: string }>}
 */
const streamText = async (options) => {
  const { abortSignal, apiKey, onChunk, ...rest } = options || {};
  const parsedInput = promptRequestSchema.safeParse(rest);
  if (!parsedInput.success) {
    throw new AppError(
      'Invalid AI streaming prompt parameters.',
      400,
      'INVALID_AI_INPUT',
      parsedInput.error.flatten().fieldErrors
    );
  }

  const client = getGeminiClient(apiKey);
  const timeoutMs = parsedInput.data.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardExternalAbort = () => controller.abort();

  if (abortSignal) {
    abortSignal.addEventListener('abort', forwardExternalAbort, { once: true });
  }

  try {
    const params = buildGenerateParams(parsedInput.data, controller.signal);
    const stream = await client.models.generateContentStream(params);

    let fullText = '';
    let lastUsageMetadata = null;
    let lastFinishReason = 'stop';

    for await (const chunk of stream) {
      const piece = chunk?.text || '';
      if (piece) {
        fullText += piece;
        if (typeof onChunk === 'function') {
          onChunk(piece);
        }
      }
      if (chunk?.usageMetadata) {
        lastUsageMetadata = chunk.usageMetadata;
      }
      if (chunk?.candidates?.[0]?.finishReason) {
        lastFinishReason = String(chunk.candidates[0].finishReason).toLowerCase();
      }
    }

    return {
      text: fullText.trim(),
      model: params.model,
      usageMetadata: lastUsageMetadata,
      finishReason: lastFinishReason,
    };
  } catch (error) {
    if (abortSignal?.aborted) {
      throw new AppError('AI streaming execution was cancelled.', 499, 'GEMINI_CANCELLED');
    }
    throw mapGeminiError(error);
  } finally {
    clearTimeout(timer);
    if (abortSignal) {
      abortSignal.removeEventListener('abort', forwardExternalAbort);
    }
  }
};

/**
 * Return non-sensitive Gemini configuration summary for /api/health checks.
 *
 * @returns {{ configured: boolean, model: string, sdk: string }}
 */
const getGeminiStatus = () => ({
  configured: Boolean(env.geminiApiKey),
  model: env.geminiModel,
  sdk: '@google/genai',
});

module.exports = {
  generateText,
  generateStructured,
  streamText,
  getGeminiStatus,
};
