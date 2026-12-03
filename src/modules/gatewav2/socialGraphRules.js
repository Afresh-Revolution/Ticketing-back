const socialEntityTypes = new Set(['performer', 'venue', 'category']);

export function normalizeSocialEntity(entityType, entityName) {
  const type = String(entityType || '').trim().toLowerCase();
  const name = String(entityName || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!socialEntityTypes.has(type) || !name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) {
    return null;
  }
  return { entityType: type, entityName: name, entityKey: name.toLowerCase() };
}
