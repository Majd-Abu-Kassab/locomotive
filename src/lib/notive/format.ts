// Dates and times as Notive shows them.

export function timeAgo(iso: string, now = Date.now()): string {
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
    const d = Math.round(h / 24);
    if (d === 1) return 'yesterday';
    if (d < 7) return `${d} days ago`;
    return formatDate(iso);
}

export function formatDate(iso: string): string {
    const d = new Date(iso);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatDateTime(iso: string): string {
    return `${formatDate(iso)}, ${formatTime(iso)}`;
}

/** Whole days until a date (0 = today). */
export function daysUntil(iso: string, now = Date.now()): number {
    return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 86400000));
}

export const BIN_DAYS = 30;
export const purgeDate = (deletedAt: string) => new Date(new Date(deletedAt).getTime() + BIN_DAYS * 86400000).toISOString();
