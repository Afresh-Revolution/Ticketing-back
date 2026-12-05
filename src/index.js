import playRoutes from './modules/play/playRoutes.js';
import notificationRoutes from './modules/notifications/notificationRoutes.js';
import appUpdateRoutes from './modules/appUpdate/appUpdate.routes.js';
import {startNotificationWorker} from './modules/notifications/notificationService.js';
import waviRoutes, {startWaviMaintenance} from './modules/wavi/waviRoutes.js';
import waiverRoutes from './modules/promotions/waiverRoutes.js';
import growthOperations from './modules/gatewav2/growthOperations.js';
import whatsappAdmin from './modules/gatewav2/whatsappAdmin.js';
import { verifyWebhook, receiveWebhook, startWhatsAppWorker, publicConfig } from './modules/gatewav2/whatsapp.js';
import "dotenv/config";

// Optional: allow outbound HTTPS with self-signed/invalid certs (e.g. corporate proxy, Resend).
// Set ALLOW_INSECURE_TLS_OUTBOUND=1 only if you get "self-signed certificate in certificate chain" from email/APIs.
if (process.env.ALLOW_INSECURE_TLS_OUTBOUND === "1") {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

import express from "express";
import { config } from "./shared/config/env.js";
import {
  ensureUserSequence,
  ensureUserPasswordCompat,
  ensureTopUserSchema,
  ensureWithdrawalDbSchema,
  ensureEventStreamingSchema,
  ensureUserEmailUnique,
  ensurePushTokenSchema,
  ensurePlaySchema,
} from "./shared/config/db.js";
import {
  applySecurityMiddleware,
  createRateLimit,
} from "./shared/middleware/security.js";
import * as authController from "./modules/auth/auth.controller.js";
import authRoutes from "./modules/auth/auth.routes.js";
import landingRoutes from "./modules/landing/landing.routes.js";
import ordersRoutes from "./modules/orders/orders.routes.js";
import { webhook as paystackWebhook } from "./modules/orders/payments.js";
import { startPaymentWorker } from "./modules/orders/paymentWorker.js";
import eventsRoutes from "./modules/events/events.routes.js";
import userRoutes from "./modules/user/user.routes.js";
import adminRoutes from "./modules/admin/admin.routes.js";
import merchOrderRoutes, { saveRequestRouter } from "./modules/merch/merch.routes.js";
import gatewav2Routes from "./modules/gatewav2/routes.js";
import { ensureGatewav2Schema } from "./modules/gatewav2/schema.js";

const app = express();
applySecurityMiddleware(app);

// Paystack webhook needs the raw body for signature verification (before JSON parser).
app.post(
  "/api/orders/paystack-webhook",
  express.raw({ type: "application/json" }),
  paystackWebhook
);

app.get('/api/whatsapp/webhook',verifyWebhook);
app.post('/api/whatsapp/webhook',express.raw({type:'application/json',limit:'256kb'}),receiveWebhook);
app.get('/api/whatsapp/config',publicConfig);
app.use(express.json({ limit: "100kb" }));

const authRateLimit = createRateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many auth requests. Please try again later.",
});
const adminRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: "Too many admin requests. Please slow down.",
});
const paymentRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: "Too many payment-related requests. Please retry shortly.",
});

// Organizer signup (Become an Organizer) – ensure these are always available
app.post("/api/auth/organizer-signup", authController.organizerSignup);
app.post("/api/auth/organizer-verify-otp", authController.organizerVerifyOtp);

app.use("/api/auth", authRateLimit, authRoutes);
app.use("/api/landing", landingRoutes);
app.use("/api/orders", paymentRateLimit, ordersRoutes);
app.use("/api/merch-orders", paymentRateLimit, merchOrderRoutes);
app.use("/api/merch-save-requests", saveRequestRouter);
app.use("/api/events", eventsRoutes);
app.use("/api/user", userRoutes);
app.use("/api/admin", adminRateLimit, adminRoutes);
app.use("/api/whatsapp/admin",adminRateLimit,whatsappAdmin);
app.use("/api/gatewav2", gatewav2Routes);
app.use("/api/growth",adminRateLimit,growthOperations);
app.use("/api/wavi",waviRoutes);
app.use("/api/play",playRoutes);
app.use("/api/promotions/first-event",waiverRoutes);
app.use("/api/notifications",notificationRoutes);
app.use('/api/app-update',appUpdateRoutes);

app.get("/robots.txt", (_req, res) => {
  const origin = (process.env.PUBLIC_API_ORIGIN || "https://ticketing-back.onrender.com").replace(/\/$/, "");
  res.type("text/plain").send(`User-agent: *\nAllow: /\n\nSitemap: ${origin}/api/gatewav2/sitemap.xml\n`);
});

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

const port = config.port;
ensureUserSequence()
  .then(() => ensureUserPasswordCompat())
  .then(() => ensureTopUserSchema())
  .then(() => ensureWithdrawalDbSchema())
  .then(() => ensureEventStreamingSchema())
  .then(() => ensureUserEmailUnique())
  .then(() => ensurePushTokenSchema())
  .then(() => ensureGatewav2Schema())
  .then(() => ensurePlaySchema())
  .then(() => {
    if(process.env.GATEWAV_DISABLE_WORKERS!=='1'){startPaymentWorker();startWhatsAppWorker();startNotificationWorker();startWaviMaintenance();}
    app.listen(port, () => {
      console.log(`Ticketing-back listening on port ${port}`);
    });
  })
  .catch((err) => {
    console.error("Startup failed:", err);
    process.exit(1);
  });
