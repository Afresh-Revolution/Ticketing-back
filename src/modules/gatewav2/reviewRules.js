import { httpError } from './access.js';

// Reservation contacts are external, so these events have no order to verify.
export function reviewEligibility(event, tickets, hasAttendance, now = Date.now()) {
  if (!event) throw httpError(404, 'Event not found');
  const reservationOnly = tickets.length > 0 && tickets.every(
    (ticket) => String(ticket.type ?? '').trim().toLowerCase() === 'reservation',
  );
  if (reservationOnly) {
    const startsAt = event.date ? new Date(event.date).getTime() : NaN;
    if (!Number.isFinite(startsAt) || startsAt > now) {
      throw httpError(403, 'Reviews for reservation events open when the event starts');
    }
    return;
  }
  if (!hasAttendance) {
    throw httpError(403, 'Only people with a paid ticket or a validated admission can review as an attendee');
  }
}
