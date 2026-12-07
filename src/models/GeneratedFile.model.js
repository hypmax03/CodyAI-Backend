const mongoose = require('mongoose');

/**
 * GeneratedFile Model (collection: "generatedfiles")
 * Stores source files produced by AI agents or edited by developers in the Code Generation Studio.
 * Every edit, approved AI update, or version restoration creates a NEW version document
 * (v1, v2, v3...) so previous code is never silently lost.
 * Security Note: Generated code is stored strictly in MongoDB and must NEVER be executed
 * directly on the host server or written blindly to server directories.
 */
const generatedFileSchema = new mongoose.Schema(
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
      index: true,
    },
    filePath: {
      type: String,
      required: true,
      trim: true,
    },
    fileName: {
      type: String,
      trim: true,
      default: '',
    },
    language: {
      type: String,
      default: 'plaintext',
      trim: true,
    },
    content: {
      type: String,
      required: true,
    },
    purpose: {
      type: String,
      trim: true,
      default: '',
    },
    dependencies: {
      type: [String],
      default: [],
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
    },
    generationSummary: {
      type: String,
      trim: true,
      default: '',
    },
    changeSummary: {
      type: String,
      trim: true,
      default: '',
    },
    editSource: {
      type: String,
      enum: [
        'ai_generated',
        'user_edited',
        'ai_regenerated',
        'version_restored',
        'debugger_fix',
        'ai_test',
      ],
      default: 'ai_generated',
    },
    reviewStatus: {
      type: String,
      enum: ['pending', 'approved', 'needs_revision'],
      default: 'pending',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Fast lookup of newest version per project & file path.
generatedFileSchema.index({ project: 1, filePath: 1, version: -1 });
// Guarantees no two records can share the same (project, filePath, version) tuple.
generatedFileSchema.index({ project: 1, filePath: 1, version: 1 }, { unique: true });
generatedFileSchema.index({ project: 1, taskId: 1, version: -1 });

generatedFileSchema.set('toJSON', {
  /**
   * Remove internal Mongoose version metadata (__v) when serializing GeneratedFile records.
   *
   * @param {unknown} _doc - Mongoose document instance.
   * @param {Record<string, unknown>} ret - Plain serialized object.
   * @returns {Record<string, unknown>} Cleaned JSON object.
   */
  transform(_doc, ret) {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('GeneratedFile', generatedFileSchema);
