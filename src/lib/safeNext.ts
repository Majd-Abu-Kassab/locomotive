/**
 * The page to send someone to after an email link, from the link's ?next=.
 * Only a path on this site: "/reset-password" is kept, while "@evil.com",
 * "//evil.com" or "https://evil.com" fall back, so a link can't forward
 * people to another site.
 */
export function safeNext(next: string | null, fallback = '/dashboard'): string {
    if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
    return next;
}
