const { createAgentDefinition } = require('./agentFactory');

/**
 * Database Agent
 * Stage 4: Designs MongoDB collections, Mongoose schemas, validation rules,
 * relationships, and indexes derived from the architecture contract.
 */
module.exports = createAgentDefinition({
  id: 'database',
  name: 'Database Agent',
  stage: 4,
  role: 'Designs MongoDB collections, Mongoose schemas, relations, and query indexes.',
  inputs: ['requirementsSpec', 'architectureContract'],
  outputs: ['collections', 'mongooseModels', 'indexStrategy'],
});
