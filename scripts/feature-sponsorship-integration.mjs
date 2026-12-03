import assert from 'node:assert/strict';
import { transaction, disconnectDb } from '../src/shared/config/db.js';
import { searchEvents } from '../src/modules/gatewav2/discover.js';
import {
  addSponsorshipDeliverable,
  applyForSponsorship,
  createSponsorshipPackage,
  decideSponsorshipApplication,
  listSponsorshipApplications,
  listSponsorshipPackages,
  reviewSponsorshipDeliverable,
  saveSponsorBrand,
  updateSponsorshipDeliverable,
  verifySponsorBrand,
} from '../src/modules/gatewav2/sponsorship.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await searchEvents({ page: 1, pageSize: 5 })).events[0];
    assert.ok(event, 'integration requires a public event');
    const manager = { userId: 0, userRole: 'superadmin' };
    const sponsor = { userId: 987654319 };
    const brand = await saveSponsorBrand(sponsor, {
      name: 'Integration Brand',
      description: 'Temporary sponsor profile',
      category: 'Technology',
      website: 'https://brand.example.test',
    });
    const packageResult = await createSponsorshipPackage(manager, String(event.id), {
      title: 'Community partner',
      description: 'A temporary test package',
      benefits: ['Logo placement', 'Event mention'],
      amount: 250000,
      currency: 'NGN',
    });
    const packages = await listSponsorshipPackages(String(event.id));
    assert.equal(packages.packages.some((item) => item.id === packageResult.package.id), true);
    await assert.rejects(
      applyForSponsorship(sponsor, String(event.id), {
        packageId: packageResult.package.id,
        proposal: 'A suitable proposal',
      }),
      (error) => error.statusCode === 403,
    );
    await verifySponsorBrand(manager, brand.brand.id, 'verified');
    const application = await applyForSponsorship(sponsor, String(event.id), {
      packageId: packageResult.package.id,
      proposal: 'We would like to support this community event.',
    });
    const replay = await applyForSponsorship(sponsor, String(event.id), {
      packageId: packageResult.package.id,
      proposal: 'Replay must not create another application.',
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.application.id, application.application.id);
    assert.equal((await listSponsorshipApplications(manager, String(event.id))).applications.length > 0, true);

    await decideSponsorshipApplication(manager, String(event.id), application.application.id, 'approved');
    const deliverable = await addSponsorshipDeliverable(manager, String(event.id), application.application.id, {
      description: 'Provide approved event artwork',
    });
    const submitted = await updateSponsorshipDeliverable(sponsor, deliverable.deliverable.id, {
      evidenceUrl: 'https://brand.example.test/artwork.png',
      description: 'Artwork submitted for organizer review.',
    });
    assert.equal(submitted.deliverable.status, 'submitted');
    const reviewed = await reviewSponsorshipDeliverable(manager, String(event.id), deliverable.deliverable.id, 'accepted');
    assert.equal(reviewed.deliverable.status, 'accepted');
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Sponsorship marketplace integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
