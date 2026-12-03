function normalized(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function rankRecommendations(events, { organizerFollows = [], socialFollows = [], savedEvents = [] } = {}) {
  const organizers = new Set(organizerFollows.map((follow) => normalized(follow.organizerName)));
  const categories = new Set(socialFollows.filter((follow) => follow.entityType === 'category').map((follow) => normalized(follow.entityName)));
  const venues = new Set(socialFollows.filter((follow) => follow.entityType === 'venue').map((follow) => normalized(follow.entityName)));
  const savedIds = new Set(savedEvents.map((event) => String(event.id)));
  const savedCategories = new Set(savedEvents.map((event) => normalized(event.category)).filter(Boolean));
  const savedCities = new Set(savedEvents.map((event) => normalized(event.cityName || event.citySlug)).filter(Boolean));

  return events
    .filter((event) => !savedIds.has(String(event.id)) && event.availability !== 'cancelled')
    .map((event) => {
      let score = 0;
      const reasons = [];
      if (organizers.has(normalized(event.organizer))) {
        score += 8;
        reasons.push('Organizer you follow');
      }
      if (categories.has(normalized(event.category))) {
        score += 5;
        reasons.push('Category you follow');
      }
      if (venues.has(normalized(event.venue))) {
        score += 4;
        reasons.push('Venue you follow');
      }
      if (savedCategories.has(normalized(event.category))) {
        score += 3;
        reasons.push('Similar to an event you saved');
      }
      const city = normalized(event.cityName || event.citySlug);
      if (city && savedCities.has(city)) {
        score += 2;
        reasons.push('In a city of an event you saved');
      }
      if (event.availability === 'sold_out') score -= 2;
      const startsAt = Date.parse(event.date);
      const daysUntil = Number.isFinite(startsAt) ? (startsAt - Date.now()) / 86400000 : null;
      if (daysUntil != null && daysUntil >= 0 && daysUntil <= 14) {
        score += 1;
        reasons.push('Starting soon');
      }
      return { event, score, reasons };
    })
    .sort((a, b) => b.score - a.score || Date.parse(a.event.date) - Date.parse(b.event.date))
    .slice(0, 20);
}
