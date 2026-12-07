const mongoose = require('mongoose');

/**
 * ReviewResult Model (collection: "reviewresults")
 * Stores structured AI code-review audits produced by the Reviewer Agent.
 * Note: Findings are AI-generated review observations (never presented as confirmed
 * static-analysis or live runtime test passes).
 */
const reviewFindingSchema = new mongoose.Schema(
  {
    findingId: { type: String, required: true, trim: true },
    severity: {
      type: String,
      enum: ['critical', 'high', 'medium', 'low', 'informational'],
      required: true,
    },
    category: { type: String, required: true, trim: true },
    filePath: { type: String, required: true, trim: true },
    location: { type: String, trim: true, default: '' },
    description: { type: String, required: true, trim: true },
    whyItMatters: { type: String, required: true, trim: true },
    suggestedFix: { type: String, required: true, trim: true },
    confidenceLevel: {
      type: String,
      enum: ['high', 'medium', 'low'],
      required: true,
    },
    findingOrigin: {
      type: String,
      default: 'ai_review',
    },
  },
  { _id: false }
);

const reviewResultSchema = new mongoose.Schema(
  {
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true,
    },
    agentRun: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AgentRun',
      default: null,
    },
    taskId: {
      type: String,
      trim: true,
      default: null,
    },
    reviewedFiles: [
      {
        filePath: { type: String, required: true },
        version: { type: Number, required: true },
        _id: false,
      },
    ],
    reviewSummary: {
      type: String,
      required: true,
      trim: true,
    },
    reviewStatus: {
      type: String,
      enum: ['passed', 'changes_requested', 'critical_issues'],
      required: true,
    },
    findings: {
      type: [reviewFindingSchema],
      default: [],
    },
    positiveObservations: {
      type: [String],
      default: [],
    },
    failedAcceptanceCriteria: {
      type: [String],
      default: [],
    },
    recommendedNextActions: {
      type: [String],
      default: [],
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

reviewResultSchema.index({ project: 1, createdAt: -1 });

reviewResultSchema.set('toJSON', {
  /**
   * Remove internal __v metadata before returning review records to clients.
   */
  transform(_doc, ret) {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('ReviewResult', reviewResultSchema);
