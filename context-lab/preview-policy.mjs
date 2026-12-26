// Standalone contract for the proposed action. No transport, storage or credentials here.
function publicCandidate(raw, policy) {
  // Only an explicitly approved, canonical public page can leave the server.
  // Exact URLs are used in this fixture. Production still needs Docmost's
  // outbound guard, including resolution, before any external request.
  if (typeof raw !== 'string' || raw.length > 2048 ||
      !policy.approvedPages?.has(raw) || /[?#%\\\s]/u.test(raw)) return false;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      url.href === raw && /^[a-z0-9.-]+\.[a-z]{2,}$/u.test(url.hostname) &&
      !/\.(internal|local|localhost|test|invalid|home|lan|onion)$/u.test(url.hostname);
  } catch {
    return false;
  }
}

function descriptionFor(card, parsed) {
  if (typeof parsed?.title !== 'string' || !card.title?.trim() ||
      parsed.title.trim() !== card.title.trim()) return;
  const value = parsed.description;
  if (typeof value !== 'string' || value.length > 500 ||
      /[<>\p{Cc}\p{Cf}]/u.test(value)) return;
  return value.trim() || undefined;
}

export async function suggestDescription(card, action, policy, deps) {
  if (!card || typeof card.title !== 'string' || !card.title.trim() ||
      (card.description != null && (typeof card.description !== 'string' ||
        card.description.trim())) ||
      action?.kind !== 'request-description' || action.confirmedUrl !== card.url ||
      policy.enabled !== true || policy.previewsDisabled !== false ||
      policy.hasServerKey !== true || policy.authenticated !== true ||
      policy.editable !== true || !publicCandidate(card.url, policy)) return;

  const url = card.url;
  const title = card.title;
  const unchanged = () => deps.stillSelected(card) === true &&
    card.url === url && card.title === title && !card.description?.trim() &&
    policy.enabled === true && policy.previewsDisabled === false &&
    policy.hasServerKey === true && policy.authenticated === true &&
    policy.editable === true && publicCandidate(url, policy);
  try {
    if (await deps.isAllowedPublicPage(url) !== true || !unchanged()) return;
    // Real adapter must enforce timeout, response size, HTTP status, provider
    // endpoint and strict outbound policy before returning parsed HTML fields.
    const result = await deps.readMetadata(url);
    if (typeof result?.url !== 'string' ||
        (result.url !== url && result.url + '/' !== url) || !unchanged()) return;
    if (new URL(result.url).href !== url) return;
    const description = descriptionFor(card, result);
    // Never pass through image URLs, icons or HTML to the editor.
    if (description) return { description };
  } catch {
    // Errors may contain URLs and request headers. Leave the native card alone.
    return;
  }
}
