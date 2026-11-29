/**
 * Registrar routes — `/api/registrar/*` (Backend_Roadmap.md Phase 4).
 *
 * Phase 6 appends the final-preview and finalize handlers to this file.
 */

'use strict';

const express = require('express');
const registrarController = require('../controllers/registrar.controller');
const { protect } = require('../middlewares/auth.middleware');
const { authorizeRoles } = require('../middlewares/role.middleware');

const router = express.Router();

router.use(protect, authorizeRoles('REGISTRAR'));

router.get('/appointments', registrarController.listQueue);
router.get('/appointments/:id/documents', registrarController.getAppointmentDocuments);
router.patch('/appointments/:id/verify-identity', registrarController.verifyIdentity);
router.post('/appointments/:id/initiate-transfer', registrarController.initiateTransfer);
router.post('/appointments/:id/generate-khasra', registrarController.generateKhasra);
router.post('/appointments/:id/reject', registrarController.rejectAppointment);

// Phase 6 — final preview + on-chain finalization
router.get('/appointments/:id/final-preview', registrarController.getFinalPreview);
router.post('/appointments/:id/finalize', registrarController.finalizeRegistryOnChain);

module.exports = router;
