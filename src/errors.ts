/** No model has a free request left today. Asking again only helps after the limits come back. */
export const isUsedUp = (error: unknown): boolean => /PerDay/.test(error instanceof Error ? error.message : String(error));

/** A short outage: worth waiting for. A used-up daily limit or a wrong key is not. */
export function isTemporary(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return !isUsedUp(error) && /\b(429|500|502|503|504)\b|RESOURCE_EXHAUSTED|fetch failed|stream ended|stalled|no first byte|high demand|overloaded|ECONN|ETIMEDOUT|EAI_AGAIN|timed? ?out/i.test(text);
}

/** The provider's quota errors are long JSON. This says what to do instead. */
export function explain(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/\bENOBUFS\b/.test(text)) return "This change is far too large to review.";
  if (!/\b429\b|RESOURCE_EXHAUSTED/.test(text)) return text;
  return /PerDay/.test(text)
    ? "The model's daily request limit is used up. Continue after it resets, or set TWO_RAVENS_MODEL to another model."
    : "The model's rate limit was reached. Wait a minute, then continue.";
}
