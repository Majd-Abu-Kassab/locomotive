// Server-only PayPal helpers: the API base, access token, and the monthly
// plans for Memotive and Notive. Never import this from client code.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { PLANS, type PlanCode } from '@/lib/subscriptions';

export const PAYPAL_MODE: 'live' | 'sandbox' = process.env.PAYPAL_MODE === 'live' ? 'live' : 'sandbox';
export const PAYPAL_BASE = PAYPAL_MODE === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';

export async function getAccessToken(): Promise<string> {
    const res = await fetch(`${PAYPAL_BASE}/v1/oauth2/token`, {
        method: 'POST',
        headers: {
            'Authorization': `Basic ${Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_SECRET}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
    });
    const data = await res.json();
    return data.access_token;
}

export class PayPalError extends Error {
    constructor(public status: number, public details: unknown) {
        super(`PayPal request failed (${status})`);
    }
}

/** Calls the PayPal REST API; throws PayPalError on a non-2xx answer. */
export async function paypal<T = Record<string, unknown>>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const token = await getAccessToken();
    const res = await fetch(`${PAYPAL_BASE}${path}`, {
        method: init.method ?? 'GET',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation',
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: 'no-store',
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new PayPalError(res.status, data);
    return data as T;
}

export function serviceClient(): SupabaseClient {
    return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

/**
 * The PayPal plan id for a monthly plan, creating the product and plan the
 * first time (per PayPal mode and price), so no dashboard setup is needed.
 */
export async function ensurePlan(admin: SupabaseClient, code: PlanCode): Promise<string> {
    const price = PLANS[code].price;
    const find = async () => {
        const { data, error } = await admin.from('paypal_plans').select('paypal_plan_id')
            .eq('mode', PAYPAL_MODE).eq('code', code).eq('price', price).maybeSingle();
        if (error) throw new Error(error.message);
        return data?.paypal_plan_id as string | undefined;
    };
    const existing = await find();
    if (existing) return existing;

    const product = await paypal<{ id: string }>('/v1/catalogs/products', {
        method: 'POST',
        body: { name: `LOCOMOTIVE ${PLANS[code].name}`, type: 'SERVICE' },
    });
    const plan = await paypal<{ id: string }>('/v1/billing/plans', {
        method: 'POST',
        body: {
            product_id: product.id,
            name: `${PLANS[code].name} monthly`,
            status: 'ACTIVE',
            billing_cycles: [{
                frequency: { interval_unit: 'MONTH', interval_count: 1 },
                tenure_type: 'REGULAR',
                sequence: 1,
                total_cycles: 0,
                pricing_scheme: { fixed_price: { value: price.toFixed(2), currency_code: 'EUR' } },
            }],
            payment_preferences: {
                auto_bill_outstanding: true,
                payment_failure_threshold: 3,
            },
        },
    });
    const { error } = await admin.from('paypal_plans').insert({
        mode: PAYPAL_MODE, code, price, paypal_product_id: product.id, paypal_plan_id: plan.id,
    });
    // Two first buyers at once: keep the plan that was saved first.
    if (error) return (await find()) ?? plan.id;
    return plan.id;
}

interface PayPalSubscription {
    id: string;
    status: string;
    plan_id: string;
    custom_id?: string;
    status_update_time?: string;
    billing_info?: { next_billing_time?: string };
}

interface PayPalTransaction {
    id: string;
    status: string;
    time: string;
    amount_with_breakdown?: { gross_amount?: { value: string; currency_code: string } };
}

/**
 * Reads a subscription from PayPal and stores what PayPal says, along with
 * any completed payments not yet in the ledger. Safe to call any number of
 * times and in any order (the webhook, activation and cancel all use it).
 * Returns the user it belongs to, or null if it isn't one of ours.
 */
export async function syncSubscription(admin: SupabaseClient, subscriptionId: string): Promise<{ userId: string; status: string } | null> {
    const sub = await paypal<PayPalSubscription>(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`);
    const userId = sub.custom_id;
    if (!userId) return null;

    const { data: planRow } = await admin.from('paypal_plans').select('code, price')
        .eq('paypal_plan_id', sub.plan_id).maybeSingle();
    if (!planRow) return null;

    const { data: existing } = await admin.from('subscriptions')
        .select('id, paid_through, cancelled_at').eq('paypal_subscription_id', sub.id).maybeSingle();

    // Access runs to the next billing date. PayPal drops that date when a
    // subscription is cancelled, so the month already paid is kept.
    const next = sub.billing_info?.next_billing_time ?? null;
    const kept = existing?.paid_through ?? null;
    let paidThrough = kept;
    if (next && (!kept || new Date(next) > new Date(kept))) paidThrough = next;
    if (!paidThrough && sub.status === 'ACTIVE') {
        // Active without a next date yet: give the first month from now.
        const d = new Date(); d.setMonth(d.getMonth() + 1); paidThrough = d.toISOString();
    }
    const cancelledAt = sub.status === 'CANCELLED' ? (existing?.cancelled_at ?? sub.status_update_time ?? new Date().toISOString()) : null;

    const row = {
        user_id: userId,
        plan: planRow.code,
        price: planRow.price,
        paypal_subscription_id: sub.id,
        status: sub.status,
        paid_through: paidThrough,
        cancelled_at: cancelledAt,
        updated_at: new Date().toISOString(),
    };
    const { error } = existing
        ? await admin.from('subscriptions').update(row).eq('id', existing.id)
        : await admin.from('subscriptions').insert(row);
    if (error) throw new Error(error.message);

    await recordPayments(admin, sub.id, userId, planRow.code);
    return { userId, status: sub.status };
}

async function recordPayments(admin: SupabaseClient, subscriptionId: string, userId: string, plan: string) {
    const end = new Date();
    const start = new Date(end.getTime() - 400 * 86_400_000);
    let list: PayPalTransaction[] = [];
    try {
        const res = await paypal<{ transactions?: PayPalTransaction[] }>(
            `/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/transactions?start_time=${start.toISOString()}&end_time=${end.toISOString()}`);
        list = (res.transactions ?? []).filter(t => t.status === 'COMPLETED');
    } catch (err) {
        // No transactions yet answers 404 on some accounts.
        if (!(err instanceof PayPalError && err.status === 404)) throw err;
    }
    if (!list.length) return;

    const { data: have } = await admin.from('payments').select('paypal_sale_id')
        .in('paypal_sale_id', list.map(t => t.id));
    const known = new Set((have ?? []).map(p => p.paypal_sale_id));
    for (const t of list) {
        if (known.has(t.id)) continue;
        const { error } = await admin.from('payments').insert({
            user_id: userId,
            section_id: null,
            amount: Number(t.amount_with_breakdown?.gross_amount?.value ?? 0),
            currency: t.amount_with_breakdown?.gross_amount?.currency_code ?? 'EUR',
            status: 'paid',
            paypal_subscription_id: subscriptionId,
            paypal_sale_id: t.id,
            subscription_plan: plan,
            created_at: t.time,
            paid_at: t.time,
        });
        // 23505: the webhook and another call recorded it at the same moment.
        if (error && error.code !== '23505') throw new Error(error.message);
    }
}
