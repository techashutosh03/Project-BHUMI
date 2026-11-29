/**
 * Auth routes — `/api/auth/*` (Backend_Roadmap.md Phase 1).
 *
 * Routes only declare HTTP paths and attach middleware. No logic here.
 */

'use strict';

const express = require('express');
const authController = require('../controllers/auth.controller');
const { protect } = require('../middlewares/auth.middleware');
const { authorizeRoles } = require('../middlewares/role.middleware');

const router = express.Router();

// --- Public ------------------------------------------------------------------
router.post('/signup', authController.signup);
router.post('/login', authController.login);
router.post('/google', authController.googleCitizenLogin);
router.post('/forgot-password', authController.forgotPassword);
router.post('/reset-password', authController.resetPassword);

// --- Protected (all three roles) ---------------------------------------------
router.get('/me', protect, authorizeRoles('CITIZEN', 'REGISTRAR', 'HQ'), authController.getMe);

module.exports = router;
