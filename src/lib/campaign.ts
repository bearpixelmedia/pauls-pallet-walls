const keys = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

export function campaignTags(input: unknown): Record<string, string> {
  const tags: Record<string, string> = {};
  if (!input || typeof input !== "object") return tags;
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) {
      tags[key] = value.trim().replace(/\s+/g, " ").slice(0, 256);
    }
  }
  return tags;
}

export function currentCampaign() {
  const tags = campaignTags(Object.fromEntries(new URLSearchParams(window.location.search)));
  const storageKey = "ppw.quoteCampaign";
  try {
    if (Object.keys(tags).length) {
      sessionStorage.setItem(storageKey, JSON.stringify(tags));
    } else {
      return campaignTags(JSON.parse(sessionStorage.getItem(storageKey) || "null"));
    }
  } catch {
    // The current URL still works when browser storage is unavailable.
  }
  return tags;
}
