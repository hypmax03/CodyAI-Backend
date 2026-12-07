const env = require('../config/env');
const { getDatabaseStatus } = require('../config/db');
const geminiService = require('../services/ai/gemini.service');
const orchestrator = require('../services/ai/orchestrator');

/**
 * GET /api/health
 * Aggregates live status from Express, MongoDB, Gemini config, and the 8-agent blueprint.
 * Notice we only return non-sensitive booleans/names—never API keys or database credentials.
 */
const getHealth = (_req, res) => {
  const database = getDatabaseStatus();
  const ai = geminiService.getGeminiStatus();
  const blueprint = orchestrator.getPipelineBlueprint();

  res.status(200).json({
    success: true,
    service: 'NeuralForge AI Backend',
    status: 'ok',
    environment: env.nodeEnv,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    database,
    ai,
    agents: {
      registeredCount: blueprint.stages.length,
      pipelineReady: false,
      stages: blueprint.stages,
    },
  });
};

module.exports = {
  getHealth,
};
