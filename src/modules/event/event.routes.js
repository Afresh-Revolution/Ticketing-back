import { Router } from 'express';
import multer from 'multer';
import * as eventController from './event.controller.js';
import * as streamController from '../stream/stream.controller.js';
import * as merchController from '../merch/merch.controller.js';
import { authMiddleware } from '../../shared/middleware/authMiddleware.js';

import { isEventMediaUpload } from '../../shared/services/cloudinary.service.js';

const router = Router();
const MAX_EVENT_MEDIA_BYTES = 100 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_EVENT_MEDIA_BYTES }, // 100MB
  fileFilter: (_req, file, cb) => {
    if (isEventMediaUpload(file)) return cb(null, true);
    return cb(new Error('Only image or video files are allowed'));
  },
});

router.get('/', eventController.list);
router.get('/feed/joscity', eventController.listForJoscity);
router.get('/:id/merch', merchController.listByEvent);
router.post('/:id/merch', authMiddleware, merchController.replaceForEvent);
router.get('/:id/live-status', streamController.getLiveStatus);
router.get('/:id/stream', streamController.getStreamAccess);
router.get('/:id', eventController.getById);
router.post('/upload-image', authMiddleware, upload.single('image'), eventController.uploadImage);
router.post('/', authMiddleware, eventController.create);
router.patch('/:id', authMiddleware, eventController.update);
router.put('/:id', authMiddleware, eventController.update);
router.patch('/:id/trending', authMiddleware, eventController.toggleTrending);
router.patch('/:id/postponed', authMiddleware, eventController.setPostponed);
router.delete('/:id', authMiddleware, eventController.remove);

export default router;
