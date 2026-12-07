const AppError = require('../../../utils/AppError');

/**
 * Shared Factory for Specialized AI Agents
 * Why: Every agent in NeuralForge AI shares the same metadata shape (id, name, stage, role,
 * inputs, outputs) and a consistent run() method. Using one factory prevents duplicating
 * this structure across all 8 agent files.
 *
 * @param {object} definition - Agent configuration metadata.
 * @param {string} definition.id - Short machine identifier (e.g., "requirement").
 * @param {string} definition.name - Human-readable title (e.g., "Requirement Agent").
 * @param {number} definition.stage - Execution order in the 8-stage pipeline (1-8).
 * @param {string} definition.role - Summary of what this agent is responsible for.
 * @param {string[]} definition.inputs - Context keys this agent reads from earlier stages.
 * @param {string[]} definition.outputs - Context keys this agent produces for later stages.
 * @returns {object} Standardized agent definition object.
 */
const createAgentDefinition = ({
  id,
  name,
  stage,
  role,
  inputs,
  outputs,
}) => {
  /**
   * Executes this agent's AI task (scheduled for activation in future milestones).
   * Day 1-2 intentionally throws a clear 501 error instead of returning fake AI results.
   */
  const run = async () => {
    throw new AppError(
      `${name} (${id}) is defined in the Day 1 architecture and will be implemented in a future milestone.`,
      501,
      'AGENT_NOT_IMPLEMENTED'
    );
  };

  return {
    id,
    name,
    stage,
    role,
    inputs,
    outputs,
    status: 'planned',
    run,
  };
};

module.exports = {
  createAgentDefinition,
};
