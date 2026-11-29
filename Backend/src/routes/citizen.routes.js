/**
 * Citizen routes — `/api/citizen/*` (Backend_Roadmap.md Phase 3).
 *
 * Every route is protected and role-restricted to CITIZEN.
 * Rules.md §5.3 — no bypass, ever.
 */

'use strict';

const express = require('express');
const citizenController = require('../controllers/citizen.controller');
const { protect } = require('../middlewares/auth.middleware');
const { authorizeRoles } = require('../middlewares/role.middleware');
const { uploadMultiple } = require('../middlewares/upload.middleware');

const router = express.Router();

// Applies to every route in this file.
router.use(protect, authorizeRoles('CITIZEN'));

router.post('/appointments', citizenController.bookAppointment);
router.post(
  '/appointments/:id/documents',
  uploadMultiple,
  citizenController.uploadAppointmentDocuments,
);
router.get('/appointments', citizenController.listAppointments);
router.get('/appointments/:id', citizenController.getAppointment);
router.get('/properties', citizenController.listProperties);

module.exports = router;
