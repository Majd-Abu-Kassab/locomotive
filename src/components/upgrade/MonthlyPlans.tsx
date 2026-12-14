'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, ShieldCheck, Sparkles } from 'lucide-react';
import { PayPalScriptProvider, PayPalButtons } from '@paypal/react-paypal-js';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useToast } from '@/components/Toast';
import {
    BOTH_SAVES, PLAN_CODES, PLANS, subscriptionLive, subscriptionState,
    type PlanCode, type SubscriptionRow,
} from '@/lib/subscriptions';

const euro = (n: number) => `€${n.toFixed(2)}`;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Monthly plans for Memotive and Notive on the Upgrade page.
 * `chosen` is lifted to the page so only one PayPal checkout (a plan or a
 * course part) is on screen at a time: they need different PayPal scripts.
 */
export default function MonthlyPlans({ userId, chosen, onChoose }: {
    userId: string;
    chosen: PlanCode | null;
    onChoose: (plan: PlanCode | null) => void;
}) {
    const supabase = useSupabase();
    const { addToast } = useToast();
    const [loaded, setLoaded] = useState(false);
    const [broken, setBroken] = useState(false);
    const [current, setCurrent] = useState<SubscriptionRow | null>(null);
    const [cover, setCover] = useState<{ memotive: boolean; notive: boolean }>({ memotive: false, notive: false });
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        const [subs, cov] = await Promise.all([
            supabase.from('subscriptions')
                .select('id, plan, price, paypal_subscription_id, status, paid_through, cancelled_at, created_at')
                .eq('user_id', userId)
                .order('created_at', { ascending: false }),
            supabase.rpc('my_plan_coverage'),
        ]);
        if (subs.error || cov.error) {
            console.error('Monthly plans:', subs.error ?? cov.error);
            setBroken(true);
        } else {
            const rows = (subs.data ?? []) as SubscriptionRow[];
            setCurrent(rows.find(s => s.status === 'ACTIVE' || s.status === 'SUSPENDED' || subscriptionLive(s)) ?? null);
            setCover({ memotive: !!cov.data?.memotive, notive: !!cov.data?.notive });
            setBroken(false);
        }
        setLoaded(true);
    }, [supabase, userId]);

    useEffect(() => { void load(); }, [load]);

    // Links to /upgrade#plans: the section only exists once loaded, so the
    // browser's own jump to the anchor misses it.
    useEffect(() => {
        if (loaded && window.location.hash === '#plans') {
            document.getElementById('plans')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }, [loaded]);

    const cancel = async () => {
        if (!current) return;
        const until = current.paid_through ? ` You keep it until ${day(current.paid_through)}.` : '';
        if (!window.confirm(`Cancel your ${PLANS[current.plan].name} plan?${until}`)) return;
        setBusy(true);
        try {
            const res = await fetch('/api/paypal/cancel-subscription', { method: 'POST' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not cancel.');
            addToast('Your plan is cancelled. Nothing more will be charged.', 'success');
            await load();
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'Could not cancel.', 'error');
        } finally {
            setBusy(false);
        }
    };

    if (!loaded) {
        return (
            <section id="plans" className="card plans-section plans-loading" aria-busy="true">
                <Loader2 size={20} className="plans-spin" />
            </section>
        );
    }
    // Table not there yet (SQL not run) or a network failure: keep the page usable.
    if (broken) return null;

    const covered = (code: PlanCode) => code === 'both' ? cover.memotive || cover.notive : cover[code];
    const allCovered = cover.memotive && cover.notive;

    return (
        <section id="plans" className="card plans-section">
            <div className="plans-head">
                <h2><Sparkles size={18} /> Monthly plans</h2>
                <p>Unlimited Memotive flashcards and Notive notes. Cancel anytime; you keep access until the end of the month you&apos;ve paid for.</p>
            </div>

            {current ? (
                <CurrentPlan sub={current} busy={busy} onCancel={cancel} />
            ) : allCovered ? (
                <p className="plans-note"><Check size={16} /> Your course already includes unlimited Memotive and Notive, so there&apos;s nothing to pay for here.</p>
            ) : (
                <>
                    <div className="plans-grid">
                        {PLAN_CODES.map(code => {
                            const p = PLANS[code];
                            const included = covered(code);
                            const partly = code === 'both' && included;
                            return (
                                <div key={code} className={`plan-card ${chosen === code ? 'selected' : ''} ${code === 'both' ? 'plan-best' : ''}`}>
                                    {code === 'both' && <span className="plan-save">Save {euro(BOTH_SAVES)}</span>}
                                    <div className="plan-name">{p.name}</div>
                                    <div className="plan-price">{euro(p.price)}<span>/month</span></div>
                                    <ul className="plan-perks">
                                        {p.perks.map(perk => <li key={perk}><Check size={14} /> {perk}</li>)}
                                    </ul>
                                    {included ? (
                                        <p className="plan-included">
                                            {partly
                                                ? `Your course already includes ${cover.notive ? 'Notive' : 'Memotive'}, so ${cover.notive ? 'Memotive' : 'Notive'} alone is enough.`
                                                : 'Included with your course'}
                                        </p>
                                    ) : (
                                        <button
                                            className={`btn ${chosen === code ? 'btn-secondary' : 'btn-primary'} plan-btn`}
                                            onClick={() => onChoose(chosen === code ? null : code)}
                                        >
                                            {chosen === code ? 'Chosen' : 'Subscribe'}
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {chosen && !covered(chosen) && (
                        <div className="plans-checkout">
                            <p className="plans-checkout-line">
                                <strong>{PLANS[chosen].name}</strong>: {euro(PLANS[chosen].price)} a month, renewed every month until you cancel.
                            </p>
                            <SubscribeButtons
                                plan={chosen}
                                onDone={async () => {
                                    addToast(`${PLANS[chosen].name} is unlocked. 🎉`, 'success');
                                    onChoose(null);
                                    await load();
                                }}
                                onError={msg => addToast(msg, 'error')}
                            />
                            <div className="security-note">
                                <ShieldCheck size={16} />
                                <span>Secured by PayPal. Cancel here or in your PayPal account at any time.</span>
                            </div>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

function CurrentPlan({ sub, busy, onCancel }: { sub: SubscriptionRow; busy: boolean; onCancel: () => void }) {
    const state = subscriptionState(sub);
    const until = sub.paid_through ? day(sub.paid_through) : '';
    return (
        <div className="plan-current">
            <div>
                <div className="plan-current-name">{PLANS[sub.plan].name} <span>· {euro(Number(sub.price))}/month</span></div>
                <div className="plan-current-state">
                    {state === 'renews' && <>Renews on {until}.</>}
                    {state === 'ends' && <>Cancelled. Your access ends on {until}. You can choose a plan again after that.</>}
                    {state === 'payment' && <>PayPal couldn&apos;t take the last payment and will try again. Please check your PayPal account.</>}
                    {state === 'ended' && <>Ended.</>}
                </div>
                {state === 'renews' && (
                    <div className="plan-current-hint">To switch plan, cancel this one and choose another once it ends.</div>
                )}
            </div>
            {(state === 'renews' || state === 'payment') && (
                <button className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>
                    {busy ? <Loader2 size={14} className="plans-spin" /> : 'Cancel plan'}
                </button>
            )}
        </div>
    );
}

function SubscribeButtons({ plan, onDone, onError }: {
    plan: PlanCode;
    onDone: () => void | Promise<void>;
    onError: (msg: string) => void;
}) {
    return (
        <PayPalScriptProvider
            options={{
                clientId: process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID || '',
                currency: 'EUR',
                intent: 'subscription',
                vault: true,
            }}
        >
            <div className="paypal-buttons-wrapper">
                <PayPalButtons
                    // A new plan needs fresh buttons, not the old plan's.
                    key={plan}
                    style={{ layout: 'vertical', color: 'blue', shape: 'rect', label: 'subscribe', height: 48 }}
                    createSubscription={async () => {
                        const res = await fetch('/api/paypal/create-subscription', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ plan }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok || !data.subscriptionId) {
                            onError(data.error || 'Could not start the subscription.');
                            throw new Error(data.error || 'No subscription id');
                        }
                        return data.subscriptionId as string;
                    }}
                    onApprove={async (data) => {
                        const res = await fetch('/api/paypal/activate-subscription', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ subscriptionId: data.subscriptionID }),
                        });
                        const out = await res.json().catch(() => ({}));
                        if (!res.ok) {
                            onError(out.error || 'Your payment went through but we could not unlock it yet. Reload in a minute.');
                            return;
                        }
                        await onDone();
                    }}
                    onError={() => onError('PayPal ran into a problem. Please try again.')}
                    onCancel={() => onError('Subscription cancelled before payment.')}
                />
            </div>
        </PayPalScriptProvider>
    );
}
