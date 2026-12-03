export function normalizeMicrosite(input = {}) {
  const slug = String(input.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null;

  const title = input.title == null ? null : String(input.title).trim();
  const description = input.description == null ? null : String(input.description).trim();
  const coverImage = input.coverImage == null ? null : String(input.coverImage).trim();
  const themeColor = input.themeColor == null ? '#1f7a5a' : String(input.themeColor).trim();
  const faqs = input.faqs == null ? [] : input.faqs;
  if ((title && title.length > 120) || (description && description.length > 2000)) return null;
  if (coverImage && (!/^https:\/\//i.test(coverImage) || coverImage.length > 500)) return null;
  if (!/^#[0-9A-Fa-f]{6}$/.test(themeColor)) return null;
  if (!Array.isArray(faqs) || faqs.length > 10) return null;

  const normalizedFaqs = [];
  for (const faq of faqs) {
    const question = String(faq?.question || '').trim();
    const answer = String(faq?.answer || '').trim();
    if (!question || question.length > 160 || !answer || answer.length > 800) return null;
    normalizedFaqs.push({ question, answer });
  }
  return { slug, title: title || null, description: description || null, coverImage: coverImage || null, themeColor, faqs: normalizedFaqs };
}
