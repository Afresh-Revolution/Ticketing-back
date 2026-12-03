import crypto from 'node:crypto';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/**
 * Generate a unique ticket reference/code for display or lookup.
 * @param {string} [prefix='TKT']
 * @returns {string}
 */
export function generateTicketCode(prefix = 'TKT') {
  const random = Array.from(crypto.randomBytes(12), (byte) => CODE_ALPHABET[byte & 31]).join('');
  return `${prefix}-${random}`;
}
