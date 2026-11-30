import jwt from 'jsonwebtoken';
import { config } from '../shared/config/env.js';

export function optionalAuth(req, res, next) {
  const auth = req.headers.authorization;
  const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return next();
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const resolvedUserId = payload.userId ?? payload.id ?? null;
    req.userId = resolvedUserId;
    req.userRole = payload.role || 'user';
    req.user = {
      id: resolvedUserId,
      role: req.userRole,
      email: payload.email ?? null,
      name: payload.name ?? null,
    };
    next();
  } catch {
    next();
  }
}

export function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) {
    return res.status(401).json({
      error: 'Unauthorized',
      code: 'AUTH_REQUIRED',
      message: 'Send Authorization: Bearer <token> to access this endpoint.',
    });
  }
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const resolvedUserId = payload.userId ?? payload.id ?? null;
    req.userId = resolvedUserId;
    req.userRole = payload.role || 'user';
    req.user = {
      id: resolvedUserId,
      role: req.userRole,
      email: payload.email ?? null,
      name: payload.name ?? null,
    };
    next();
  } catch {
    return res.status(401).json({
      error: 'Invalid or expired token',
      code: 'TOKEN_INVALID',
      message: 'Your session may have expired. Please sign in again.',
    });
  }
}

export function requireSuperAdmin(req, res, next) {
  if (req.userRole !== 'superadmin') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}
