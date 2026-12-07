// Mongoose defines structured MongoDB schemas and provides model query methods.
const mongoose = require('mongoose');
// bcryptjs hashes passwords and verifies plaintext logins without storing raw passwords.
const bcrypt = require('bcryptjs');

const SUPPORTED_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
];

const RESPONSE_STYLES = ['concise', 'balanced', 'detailed'];

/**
 * User Model (collection: "users")
 * Stores registered NeuralForge AI accounts, role permissions, and password hashes.
 * Used by authentication routes and as the "owner" reference on Project documents.
 */
const userSchema = new mongoose.Schema(
  {
    // Display name shown in the dashboard profile area.
    name: {
      type: String,
      required: [true, 'Name is required.'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters.'],
      maxlength: [100, 'Name cannot exceed 100 characters.'],
    },

    // Login email; "unique: true" creates a MongoDB unique index to block duplicate accounts.
    email: {
      type: String,
      required: [true, 'Email is required.'],
      unique: true,
      lowercase: true,
      trim: true,
    },

    // Hashed password only (never store plaintext!).
    // "select: false" prevents Mongoose from returning this field unless explicitly requested with .select('+passwordHash').
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required.'],
      select: false,
    },

    // Role-based access control: new accounts always start as 'developer'.
    // Admin privileges can only be assigned on the backend/database, never from signup forms.
    role: {
      type: String,
      enum: ['developer', 'admin'],
      default: 'developer',
    },

    // Subscription tier placeholder for future quota management.
    plan: {
      type: String,
      enum: ['free', 'pro', 'enterprise'],
      default: 'free',
    },

    // Allows disabling an account without deleting historical projects.
    isActive: {
      type: Boolean,
      default: true,
    },

    // Tracks the user's most recent successful login timestamp.
    lastLoginAt: {
      type: Date,
      default: null,
    },

    // Persistent AI generation preferences applied across orchestrator & agents.
    aiPreferences: {
      preferredModel: {
        type: String,
        enum: SUPPORTED_GEMINI_MODELS,
        default: 'gemini-2.5-flash',
      },
      temperature: {
        type: Number,
        min: 0,
        max: 1.5,
        default: 0.25,
      },
      responseStyle: {
        type: String,
        enum: RESPONSE_STYLES,
        default: 'balanced',
      },
    },
  },
  {
    // Automatically adds and updates "createdAt" and "updatedAt" fields.
    timestamps: true,
  }
);

/**
 * Compare a candidate plaintext password (from a login request) against this user's stored hash.
 * Note: Ensure the query used .select('+passwordHash') before calling this method.
 *
 * @param {string} candidatePassword - Raw password entered by the user.
 * @returns {Promise<boolean>} True if the password matches the stored hash.
 */
userSchema.methods.comparePassword = async function comparePassword(candidatePassword) {
  if (!this.passwordHash || !candidatePassword) {
    return false;
  }
  return bcrypt.compare(candidatePassword, this.passwordHash);
};

// Defense-in-depth: strip passwordHash and internal __v whenever a User is serialized to JSON.
userSchema.set('toJSON', {
  /**
   * Transform Mongoose document into a safe public JSON object for API responses.
   *
   * @param {unknown} _doc - Original Mongoose document (unused).
   * @param {Record<string, unknown>} ret - Plain object about to be serialized.
   * @returns {Record<string, unknown>} Sanitized user object without passwordHash.
   */
  transform(_doc, ret) {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  },
});

const User = mongoose.model('User', userSchema);
User.SUPPORTED_GEMINI_MODELS = SUPPORTED_GEMINI_MODELS;
User.RESPONSE_STYLES = RESPONSE_STYLES;

module.exports = User;
