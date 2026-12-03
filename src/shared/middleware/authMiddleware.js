import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import { query } from '../config/db.js';

export async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }


  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    const decodedId = decoded.userId ?? decoded.id;
    const isSyntheticSuperAdmin =
      decoded.role === 'superadmin' &&
      (decodedId === 0 || decodedId === '0' || decodedId == null);
    if (isSyntheticSuperAdmin) {
      req.userId = 0;
      req.userRole = 'superadmin';
      req.user = {
        id: 0,
        email: decoded.email || config.superAdminEmail,
        name: decoded.name || 'Super Admin',
        role: 'superadmin'
      };
      return next();
    }
    const { rows } = await query(
      'SELECT id, email, name, role FROM "User" WHERE id::text = $1::text',
      [String(decodedId)]
    );
    const user = rows[0];
    if (!user) return res.status(401).json({ error: 'User not found' });
    req.user = user;
    req.userId = user.id;
    req.userRole = user.role || decoded.role || 'user';
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function authorizeRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    next();
  };
}

export function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    req.user = null;
    return next();
  }
  jwt.verify(token, config.jwtSecret, async (err, decoded) => {
    if (err) {
      req.user = null;
      return next();
    }
    try {
      const decodedId = decoded.userId ?? decoded.id;
      if (decoded.role === 'superadmin' && (decodedId === 0 || decodedId === '0' || decodedId == null)) {
        req.userId = 0;
        req.userRole = 'superadmin';
        req.user = {
          id: 0,
          email: decoded.email || config.superAdminEmail,
          name: decoded.name || 'Super Admin',
          role: 'superadmin'
        };
        return next();
      }
      const { rows } = await query(
        'SELECT id, email, name, role FROM "User" WHERE id::text = $1::text',
        [String(decodedId)]
      );
      const user = rows[0] ?? null;
      req.user = user;
      req.userId = user?.id ?? decodedId;
      req.userRole = user?.role ?? decoded.role ?? 'user';
    } catch {
      req.user = null;
      req.userId = null;
      req.userRole = null;
    }
    next();
  });
}
