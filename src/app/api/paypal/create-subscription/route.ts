import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient as createSupabaseServer } from '@/lib/supabase-server';
import { ensurePlan, paypal, PayPalError, serviceClient } from '@/lib/paypal';
import { PLAN_CODES, subscriptionLive, type PlanCode } from '@/lib/subscriptions';

const bodySchema = z.object({ plan: z.enum(PLAN_CODES as [PlanCode, ...PlanCode[]]) });

// POST /api/paypal/create-subscription  Body: { plan }
// Creates the PayPal subscription for the signed-in student and returns its
// id to the PayPal button. The student id goes in custom_id, which is how
// activation and the webhook know whose it is.
export async function POST(req: NextRequest) {
    try {
        const supabase = await createSupabaseServer();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });

        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Unknown plan.' }, { status: 400 });
        const { plan } = parsed.data;

        const admin = serviceClient();

        // One subscription at a time.
        const { data: subs, error: subsErr } = await admin.from('subscriptions')
            .select('status, paid_through').eq('user_id', user.id);
        if (subsErr) throw new Error(subsErr.message);
        if ((subs ?? []).some(s => s.status === 'ACTIVE' || s.status === 'SUSPENDED' || subscriptionLive(s))) {
            return NextResponse.json({ error: 'You already have a monthly plan. You can choose another once it ends.' }, { status: 409 });
        }

        // Nothing to pay for if a course part already includes it.
        const { data: cover, error: coverErr } = await admin.rpc('plan_coverage', { uid: user.id });
        if (coverErr) throw new Error(coverErr.message);
        const covered = plan === 'both' ? (cover?.memotive || cover?.notive) : cover?.[plan];
        if (covered) {
            return NextResponse.json({ error: 'Your course already includes this.' }, { status: 409 });
        }

        const planId = await ensurePlan(admin, plan);
        const sub = await paypal<{ id: string }>('/v1/billing/subscriptions', {
            method: 'POST',
            body: {
                plan_id: planId,
                custom_id: user.id,
                application_context: {
                    brand_name: 'LOCOMOTIVE',
                    shipping_preference: 'NO_SHIPPING',
                    user_action: 'SUBSCRIBE_NOW',
                },
            },
        });
        return NextResponse.json({ subscriptionId: sub.id });
    } catch (err) {
        console.error('create-subscription error:', err instanceof PayPalError ? JSON.stringify(err.details) : err);
        return NextResponse.json({ error: 'Could not start the subscription. Please try again.' }, { status: 500 });
    }
}
