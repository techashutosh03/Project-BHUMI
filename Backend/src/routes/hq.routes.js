/**
 * HQ routes — `/api/hq/*` (Backend_Roadmap.md Phase 7).
 *
 * Every route is restricted to HQ. CITIZEN and REGISTRAR receive 403.
 */

'use strict';

const express = require('express');
const hqController = require('../controllers/hq.controller');
const { protect } = require('../middlewares/auth.middleware');
const { authorizeRoles } = require('../middlewares/role.middleware');

const router = express.Router();

router.use(protect, authorizeRoles('HQ'));

router.get('/stats', hqController.getStats);

router.get('/registrars', hqController.listRegistrars);
router.post('/registrars', hqController.createRegistrar);
router.patch('/registrars/:id/status', hqController.setRegistrarStatus);

router.get('/audit-logs', hqController.getAuditLogs);
router.get('/sync-failures', hqController.getSyncFailures);

module.exports = router;
