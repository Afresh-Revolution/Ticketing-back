import {readFileSync} from 'node:fs';
import {query,disconnectDb} from '../src/shared/config/db.js';
try {
 for(const file of ['026_payment_reliability.sql','027_discovery_operations.sql','028_inventory_guards.sql','029_refund_attribution.sql','030_growth_operations.sql','031_delivery_reliability.sql','032_payment_processing_fees.sql','033_event_notifications.sql','034_wavi.sql','035_first_event_waiver.sql','036_watchlist_alerts.sql','037_play.sql','038_event_pulse.sql','039_event_pulse_polls.sql','040_circle_group_offers.sql','041_experience_guestbook.sql','042_promoter_campaign_controls.sql','043_social_follows.sql','044_ephemeral_stories.sql','045_event_microsites.sql','046_ticket_waitlist.sql','047_offline_scan_sync.sql','048_event_agenda.sql','049_vendor_marketplace.sql','050_sponsorship_marketplace.sql','051_event_certificates.sql','052_event_surveys.sql','053_play_coupon_rewards.sql','054_event_edit_columns.sql']) {
  await query(readFileSync(new URL('../db/migrations/'+file,import.meta.url),'utf8'));
  console.log('Applied '+file);
 }
}finally{await disconnectDb();}
