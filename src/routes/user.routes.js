/**
 * User Management Routes (/api/users)
 * Protected by BOTH authentication (valid JWT) and role authorization ("admin" only).
 */
const express = require('express');
const { listUsers } = require('../controllers/user.controller');
const { authenticate, authorizeRoles } = require('../middleware/auth.middleware');

const router = express.Router();

router.get('/', authenticate, authorizeRoles('admin'), listUsers);

module.exports = router;
