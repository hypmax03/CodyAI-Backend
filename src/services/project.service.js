/**
 * Project Service
 * Encapsulates all MongoDB queries and business rules for projects:
 * creating projects, searching/filtering/sorting, computing real stats,
 * updating, and deleting.
 */
const {
  AgentRun,
  ArchitectureVersion,
  GeneratedFile,
  Project,
  ReviewResult,
  TestResult,
} = require('../models');

/**
 * Escape special Regular Expression characters so user search input
 * is matched literally and cannot cause regex errors or ReDoS slowdowns.
 *
 * @param {string} text - Raw search query entered by the user.
 * @returns {string} Escaped regex-safe string.
 */
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Convert a frontend sort option into a Mongoose sort object.
 *
 * @param {'updated'|'newest'|'oldest'} sortKey - Requested sort order.
 * @returns {Record<string, 1|-1>} Mongoose sort specification.
 */
const buildSortOrder = (sortKey) => {
  if (sortKey === 'newest') {
    return { createdAt: -1 };
  }
  if (sortKey === 'oldest') {
    return { createdAt: 1 };
  }
  return { updatedAt: -1 };
};

/**
 * Create a new project owned by the currently authenticated user.
 *
 * @param {string} ownerId - Authenticated user's MongoDB ObjectId.
 * @param {object} projectInput - Validated project fields from req.body.
 * @returns {Promise<import('mongoose').Document>} Newly saved Project document.
 */
const createProject = async (ownerId, projectInput) => {
  const project = await Project.create({
    owner: ownerId,
    name: projectInput.name,
    description: projectInput.description,
    ...(projectInput.targetStack ? { targetStack: projectInput.targetStack } : {}),
    ...(projectInput.aiPreferences ? { aiPreferences: projectInput.aiPreferences } : {}),
    ...(projectInput.status ? { status: projectInput.status } : {}),
    ...(projectInput.currentStage ? { currentStage: projectInput.currentStage } : {}),
  });

  return project;
};

/**
 * List projects belonging to the logged-in user with optional search, status filter, and sort.
 *
 * @param {object} currentUser - Authenticated User document from req.user.
 * @param {object} filters - Validated query parameters ({ search, status, sort, limit }).
 * @returns {Promise<Array<import('mongoose').Document>>} Matching projects.
 */
const listProjects = async (currentUser, filters) => {
  const query = {
    owner: currentUser._id,
  };

  if (filters.status && filters.status !== 'all') {
    query.status = filters.status;
  }

  if (filters.search) {
    query.name = { $regex: escapeRegex(filters.search), $options: 'i' };
  }

  const sortOrder = buildSortOrder(filters.sort);

  return Project.find(query)
    .sort(sortOrder)
    .limit(filters.limit)
    .populate('owner', 'name email role');
};

/**
 * Compute real project counts and the 5 most recently updated projects for the dashboard.
 * Uses a single MongoDB aggregation pipeline for status counts instead of running 6 separate queries.
 *
 * @param {object} currentUser - Authenticated User document from req.user.
 * @returns {Promise<object>} Real database counts and recent project summaries.
 */
const getProjectStats = async (currentUser) => {
  const [groupedCounts, recentProjects] = await Promise.all([
    Project.aggregate([
      { $match: { owner: currentUser._id } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Project.find({ owner: currentUser._id })
      .sort({ updatedAt: -1 })
      .limit(5)
      .select('name status currentStage updatedAt createdAt'),
  ]);

  const countsByStatus = {
    planning: 0,
    in_progress: 0,
    completed: 0,
    paused: 0,
    archived: 0,
  };

  let totalProjects = 0;
  for (const entry of groupedCounts) {
    if (entry._id in countsByStatus) {
      countsByStatus[entry._id] = entry.count;
    }
    totalProjects += entry.count;
  }

  return {
    totalProjects,
    planningProjects: countsByStatus.planning,
    inProgressProjects: countsByStatus.in_progress,
    completedProjects: countsByStatus.completed,
    pausedProjects: countsByStatus.paused,
    archivedProjects: countsByStatus.archived,
    recentActivity: recentProjects,
  };
};

/**
 * Apply validated updates to an already-authorized Project document.
 *
 * @param {import('mongoose').Document} project - Authorized Project loaded by middleware.
 * @param {object} updates - Validated partial update payload.
 * @returns {Promise<import('mongoose').Document>} Updated Project document.
 */
const updateProject = async (project, updates) => {
  if (updates.name !== undefined) {
    project.name = updates.name;
  }
  if (updates.description !== undefined) {
    project.description = updates.description;
  }
  if (updates.status !== undefined) {
    project.status = updates.status;
  }
  if (updates.currentStage !== undefined) {
    project.currentStage = updates.currentStage;
  }
  if (updates.targetStack !== undefined) {
    project.targetStack = {
      frontend: updates.targetStack.frontend || project.targetStack.frontend,
      backend: updates.targetStack.backend || project.targetStack.backend,
      database: updates.targetStack.database || project.targetStack.database,
    };
  }
  if (updates.aiPreferences !== undefined) {
    const current = project.aiPreferences || {};
    project.aiPreferences = {
      preferredModel:
        updates.aiPreferences.preferredModel !== undefined
          ? updates.aiPreferences.preferredModel
          : current.preferredModel || '',
      temperature:
        updates.aiPreferences.temperature !== undefined
          ? updates.aiPreferences.temperature
          : current.temperature ?? null,
      customInstructions:
        updates.aiPreferences.customInstructions !== undefined
          ? updates.aiPreferences.customInstructions
          : current.customInstructions || '',
    };
  }

  await project.save();
  return project;
};

/**
 * Permanently delete an already-authorized Project document AND cascade-delete all
 * child resources belonging solely to that project (never leaving orphaned DB documents).
 *
 * @param {import('mongoose').Document} project - Authorized Project loaded by middleware.
 * @returns {Promise<void>}
 */
const deleteProject = async (project) => {
  await Promise.all([
    AgentRun.deleteMany({ project: project._id }),
    GeneratedFile.deleteMany({ project: project._id }),
    ArchitectureVersion.deleteMany({ project: project._id }),
    ReviewResult.deleteMany({ project: project._id }),
    TestResult.deleteMany({ project: project._id }),
  ]);

  await project.deleteOne();
};

module.exports = {
  createProject,
  listProjects,
  getProjectStats,
  updateProject,
  deleteProject,
};
