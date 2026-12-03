import assert from 'node:assert/strict';
import { transaction, disconnectDb } from '../src/shared/config/db.js';
import { searchEvents } from '../src/modules/gatewav2/discover.js';
import {
  listVerifiedVendors,
  requestVendorQuote,
  respondToVendorQuote,
  saveVendorProfile,
  saveVendorService,
  setVendorVerification,
} from '../src/modules/gatewav2/vendors.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await searchEvents({ page: 1, pageSize: 5 })).events[0];
    assert.ok(event, 'integration requires a public event');
    const vendor = { userId: 987654320 };
    const manager = { userId: 0, userRole: 'superadmin' };
    const profile = await saveVendorProfile(vendor, {
      businessName: 'Integration Vendor',
      bio: 'Temporary rollback-only vendor',
      location: 'Jos',
      categories: ['Photography'],
      portfolio: ['https://portfolio.example.test/sample'],
    });
    const vendorId = profile.profile.id;
    assert.equal(profile.profile.verificationStatus, 'pending');
    const unverified = await listVerifiedVendors({ category: 'Photography' });
    assert.equal(unverified.some((row) => row.id === vendorId), false);
    await setVendorVerification(manager, vendorId, 'verified');
    const service = await saveVendorService(vendor, {
      title: 'Event photography',
      category: 'Photography',
      description: 'Vendor-supplied sample service',
      priceFrom: 100000,
      priceTo: 150000,
      currency: 'NGN',
      availability: 'Availability to be confirmed directly',
      status: 'published',
    });
    const vendors = await listVerifiedVendors({ category: 'Photography', city: 'Jos' });
    assert.equal(vendors.some((row) => row.id === vendorId && row.serviceId === service.service.id), true);

    const request = await requestVendorQuote(manager, String(event.id), {
      serviceId: service.service.id,
      message: 'Please send a quote for this event.',
      budgetAmount: 120000,
    });
    assert.equal(request.request.status, 'pending');
    const proposed = await respondToVendorQuote(vendor, request.request.id, {
      status: 'proposed',
      quoteAmount: 125000,
      response: 'Quote only; no payment is collected.',
    });
    assert.equal(proposed.request.status, 'proposed');
    await assert.rejects(
      saveVendorProfile(vendor, {
        businessName: 'Integration Vendor Updated',
        categories: ['Photography'],
        portfolio: ['javascript:alert(1)'],
      }),
      (error) => error.statusCode === 400,
    );
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Vendor marketplace integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
