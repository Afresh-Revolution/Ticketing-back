import express from 'express';
import { getAppUpdateStatus } from './appUpdateService.js';

const router = express.Router();
router.get('/', async (req, res, next) => {
  try {
    const platform = String(req.query.platform || '').toLowerCase();
    const version = String(req.query.version || '');
    if (!['ios', 'android'].includes(platform)) return res.status(400).json({ error: 'Choose ios or android as the platform.' });
    if (!/^\d+(\.\d+){0,3}$/.test(version)) return res.status(400).json({ error: 'A valid installed app version is required.' });
    res.set('Cache-Control', 'no-store');
    return res.json(await getAppUpdateStatus(platform, version));
  } catch (error) {
    return next(error);
  }
});

export default router;
