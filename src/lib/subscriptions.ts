// Monthly plans for Memotive and Notive. Shared by the Upgrade page and the
// PayPal routes. Prices are the client's (2026-12-15), charged as they are.

export type PlanCode = 'memotive' | 'notive' | 'both';
export const PLAN_CODES: PlanCode[] = ['memotive', 'notive', 'both'];

export const PLANS: Record<PlanCode, { name: string; price: number; perks: string[] }> = {
    memotive: { name: 'Memotive', price: 3.97, perks: ['Unlimited flashcards', 'Study every card, every day'] },
    notive: { name: 'Notive', price: 4.97, perks: ['Unlimited notes and pages', 'No character limit'] },
    both: { name: 'Memotive + Notive', price: 7.37, perks: ['Everything in both', 'One monthly payment'] },
};

/** What "Both" saves against buying the two apart. */
export const BOTH_SAVES = Math.round((PLANS.memotive.price + PLANS.notive.price - PLANS.both.price) * 100) / 100;

/** Access kept after a missed renewal while PayPal retries it. Must match sub_covers() in supabase/subscriptions.sql. */
export const SUBSCRIPTION_GRACE_DAYS = 3;

export interface SubscriptionRow {
    id: string;
    plan: PlanCode;
    price: number;
    paypal_subscription_id: string;
    status: string;
    paid_through: string | null;
    cancelled_at: string | null;
    created_at: string;
}

/** Access still running (paid month, or inside the grace days)? */
export function subscriptionLive(s: Pick<SubscriptionRow, 'paid_through'>, now = Date.now()): boolean {
    if (!s.paid_through) return false;
    return new Date(s.paid_through).getTime() + SUBSCRIPTION_GRACE_DAYS * 86_400_000 > now;
}

/** One line for the student about where their subscription stands. */
export function subscriptionState(s: SubscriptionRow): 'renews' | 'ends' | 'payment' | 'ended' {
    if (!subscriptionLive(s)) return 'ended';
    if (s.status === 'ACTIVE') return 'renews';
    if (s.status === 'SUSPENDED') return 'payment';
    return 'ends';
}

export const planLabel = (code: string | null | undefined) =>
    code && code in PLANS ? PLANS[code as PlanCode].name : 'Monthly plan';
