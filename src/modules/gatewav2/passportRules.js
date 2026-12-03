function normalized(value) {
  return String(value || '').trim().toLowerCase();
}

export function passportAchievements(stamps) {
  const events = new Map();
  for (const stamp of Array.isArray(stamps) ? stamps : []) {
    const eventId = String(stamp?.eventId || '');
    if (!eventId || events.has(eventId)) continue;
    events.set(eventId, {
      category: normalized(stamp.category),
      city: normalized(stamp.city),
    });
  }
  const attended = events.size;
  const categories = [...events.values()].map((event) => event.category).filter(Boolean);
  const cities = new Set([...events.values()].map((event) => event.city).filter(Boolean));
  const definitions = [
    { id: 'first_wave', title: 'First Wave', description: 'Attend your first verified event.', goal: 1, progress: attended },
    { id: 'music_lover', title: 'Music Lover', description: 'Attend a verified music or concert event.', goal: 1, progress: Number(categories.some((category) => /music|concert/.test(category))) },
    { id: 'food_explorer', title: 'Food Explorer', description: 'Attend a verified food or culinary event.', goal: 1, progress: Number(categories.some((category) => /food|culinary|restaurant/.test(category))) },
    { id: 'conference_enthusiast', title: 'Conference Enthusiast', description: 'Attend a verified conference.', goal: 1, progress: Number(categories.some((category) => /conference|summit/.test(category))) },
    { id: 'city_explorer', title: 'City Explorer', description: 'Attend verified events in three different cities.', goal: 3, progress: cities.size },
    { id: 'social_explorer', title: 'Social Explorer', description: 'Explore three different event categories.', goal: 3, progress: new Set(categories).size },
  ];
  return {
    stats: {
      attendedEvents: attended,
      citiesVisited: cities.size,
      categoriesExplored: new Set(categories).size,
    },
    achievements: definitions.map((achievement) => ({
      ...achievement,
      progress: Math.min(achievement.goal, achievement.progress),
      earned: achievement.progress >= achievement.goal,
    })),
  };
}
