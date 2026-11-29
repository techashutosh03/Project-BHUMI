/**
 * Payment routes — `/api/payments/*` (Backend_Roadmap.md Phase 5).
 */

'use strict';

const express = require('express');
const paymentController = require('../controllers/payment.controller');
const { protect } = require('../middlewares/auth.middleware');
const { authorizeRoles } = require('../middlewares/role.middleware');

const router = express.Router();

router.use(protect);

router.post('/create-order', authorizeRoles('CITIZEN', 'REGISTRAR'), paymentController.createOrder);
router.post('/verify', authorizeRoles('CITIZEN', 'REGISTRAR'), paymentController.verify);
router.get('/:appointmentId', authorizeRoles('CITIZEN', 'REGISTRAR', 'HQ'), paymentController.getPayment);

module.exports = router;
