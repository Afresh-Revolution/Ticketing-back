import express from 'express';
import multer from 'multer';
import * as eventsController from './events.controller.js';
import * as streamController from '../stream/stream.controller.js';
import * as merchController from '../merch/merch.controller.js';
import { requireAuth } from '../../middleware/auth.js';

import { isEventMediaUpload } from '../../shared/services/cloudinary.service.js';

const router = express.Router();
const MAX_EVENT_MEDIA_BYTES = 100 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_EVENT_MEDIA_BYTES },
  fileFilter: (_req, file, cb) => {
    if (isEventMediaUpload(file)) return cb(null, true);
    return cb(new Error('Only image or video files are allowed'));
  },
});

router.get('/', eventsController.listEvents);
router.get('/:id/merch', merchController.listByEvent);
router.post('/:id/merch', requireAuth, merchController.replaceForEvent);
router.get('/:id/live-status', streamController.getLiveStatus);
router.get('/:id/stream', streamController.getStreamAccess);
router.get('/:id', eventsController.getEvent);
router.post('/upload-image', requireAuth, upload.single('image'), eventsController.uploadImage);
router.post('/', requireAuth, eventsController.createEvent);
router.patch('/:id/trending', requireAuth, eventsController.setTrending);
router.patch('/:id', requireAuth, eventsController.updateEvent);
router.put('/:id', requireAuth, eventsController.updateEvent);
router.delete('/:id', requireAuth, eventsController.deleteEvent);

export default router;
