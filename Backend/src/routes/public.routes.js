/**
 * Public verification routes — `/api/verify/*` (Backend_Roadmap.md Phase 6).
 *
 * Deliberately unauthenticated: anyone may verify a land record.
 * The controller enforces the minimum-exposure rule (Rules.md §7.4).
 */

'use strict';

const express = require('express');
const publicController = require('../controllers/public.controller');

const router = express.Router();

router.get('/:khasraNumber', publicController.verifyKhasra);

module.exports = router;
