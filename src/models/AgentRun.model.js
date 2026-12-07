const mongoose = require('mongoose');

/**
 * AgentRun Model (collection: "agentruns")
 * Records every execution of a specialized AI agent (Requirement, Planner, Architect, etc.).
 * Stores who triggered the run, input context, structured output, token usage, timing, and errors.
 */
const agentRunSchema = new mongoose.Schema(
  {
    // Project this agent run belongs to (optional if user tests a standalone prompt first).
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      default: null,
      index: true,
    },

    // Authenticated user who triggered this AI execution (used for ownership & auditing).
    triggeredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Triggering user is required.'],
      index: true,
    },

    // Identifies which of the 8 specialized agents executed this run.
    agentName: {
      type: String,
      required: true,
      enum: [
        'requirement',
        'planner',
        'architect',
        'database',
        'developer',
        'reviewer',
        'debugger',
        'testing',
      ],
      index: true,
    },

    // Lifecycle status of this orchestration / agent execution.
    status: {
      type: String,
      enum: ['pending', 'queued', 'running', 'completed', 'failed', 'cancelled'],
      default: 'pending',
    },

    // Exact Gemini model ID used (e.g., "gemini-2.5-flash").
    modelUsed: {
      type: String,
      trim: true,
      default: null,
    },

    // Structured inputs passed to the agent for reproducibility and history inspection.
    inputContext: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // Zod-validated structured JSON result returned by the agent.
    outputArtifact: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // Token usage reported by Gemini SDK (prompt, output, and total tokens).
    tokenUsage: {
      promptTokens: { type: Number, default: null },
      candidatesTokens: { type: Number, default: null },
      totalTokens: { type: Number, default: null },
    },

    // Safe, non-sensitive error message if status === 'failed'.
    errorMessage: {
      type: String,
      default: null,
    },

    startedAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    durationMs: {
      type: Number,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Fast lookup of recent runs and active pending/running runs per project and agent.
agentRunSchema.index({ project: 1, agentName: 1, createdAt: -1 });
agentRunSchema.index({ project: 1, agentName: 1, status: 1 });

agentRunSchema.set('toJSON', {
  /**
   * Remove internal Mongoose version key before serializing an AgentRun to JSON.
   */
  transform(_doc, ret) {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('AgentRun', agentRunSchema);
