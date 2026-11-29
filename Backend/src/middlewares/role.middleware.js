/**
 * Role-Based Access Control (Backend_Roadmap.md Phase 1).
 *
 * Usage:
 *   router.get('/x', protect, authorizeRoles('REGISTRAR', 'HQ'), handler)
 *
 * Rules.md §5.3/§5.4:
 *   - Must run AFTER `protect` (needs `req.user`).
 *   - Never trusts a role supplied by the frontend body/header.
 */

'use strict';

/**
 * @param  {...('CITIZEN'|'REGISTRAR'|'HQ')} allowedRoles
 * @returns {import('express').RequestHandler}
 */
function authorizeRoles(...allowedRoles) {
  const allowed = new Set(allowedRoles);

  return function roleGuard(req, res, next) {
    if (!req.user) {
      // Defensive: indicates `protect` was not mounted before this guard.
      return res.status(401).json({
        status: 'error',
        message: 'Not authorized.',
      });
    }

    if (!allowed.has(req.user.role)) {
      return res.status(403).json({
        status: 'error',
        message: `Forbidden — this action requires one of: ${[...allowed].join(', ')}.`,
      });
    }

    return next();
  };
}

module.exports = { authorizeRoles };
