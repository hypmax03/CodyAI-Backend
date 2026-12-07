const { z } = require('zod');

const promptRequestSchema = z.object({
  prompt: z.string().trim().min(1, 'Prompt must not be empty.').max(50000),
  systemInstruction: z.string().trim().max(12000).optional(),
  model: z.string().trim().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(1).max(65536).optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
  maxRetries: z.number().int().min(0).max(4).optional(),
});

const structuredPromptSchema = promptRequestSchema.extend({
  schema: z.custom((val) => val && typeof val.safeParse === 'function', {
    message: 'A valid Zod schema is required for structured generation.',
  }),
});

module.exports = {
  promptRequestSchema,
  structuredPromptSchema,
};
