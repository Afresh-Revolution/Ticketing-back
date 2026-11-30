import {readFileSync} from 'node:fs';
import {query,disconnectDb} from '../src/shared/config/db.js';
try {
 for(const file of ['026_payment_reliability.sql','027_discovery_operations.sql','028_inventory_guards.sql','029_refund_attribution.sql','030_growth_operations.sql','031_delivery_reliability.sql']) {
  await query(readFileSync(new URL('../db/migrations/'+file,import.meta.url),'utf8'));
  console.log('Applied '+file);
 }
}finally{await disconnectDb();}
