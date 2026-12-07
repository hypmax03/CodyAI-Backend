const { z } = require('zod');
const geminiService = require('../src/services/ai/gemini.service');

const verifySchema = z.object({
  status: z.string(),
  platform: z.string(),
  capabilities: z.array(z.string()).min(1),
});

async function main() {
  console.log('1. Checking Gemini configuration:', geminiService.getGeminiStatus());

  const textResult = await geminiService.generateText({
    prompt: 'Reply with a single short sentence confirming Gemini API connectivity.',
    temperature: 0.2,
  });
  console.log('2. Plain text response:', textResult.text);
  console.log('   Usage metadata:', textResult.usageMetadata);

  const structuredResult = await geminiService.generateStructured({
    prompt:
      'Return JSON describing NeuralForge AI with fields: status ("ready"), platform ("NeuralForge AI"), and capabilities (array of 3 short strings).',
    schema: verifySchema,
    temperature: 0.2,
  });
  console.log('3. Zod-validated JSON response:', structuredResult.data);
  console.log('   Usage metadata:', structuredResult.usageMetadata);
}

main().catch((error) => {
  console.error('Verification failed:', {
    statusCode: error.statusCode,
    code: error.code,
    message: error.message,
  });
  process.exit(1);
});
