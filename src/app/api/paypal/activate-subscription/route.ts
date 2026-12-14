import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient as createSupabaseServer } from '@/lib/supabase-server';
import { paypal, PayPalError, serviceClient, syncSubscription } from '@/lib/paypal';

const bodySchema = z.object({ subscriptionId: z.string().min(1).max(64) });

// POST /api/paypal/activate-subscription  Body: { subscriptionId }
// Called after the student approves in PayPal. Stores the subscription so
// access unlocks at once, without waiting for the webhook.
export async function POST(req: NextRequest) {
    try {
        const supabase = await createSupabaseServer();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });

        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Missing subscription.' }, { status: 400 });
        const { subscriptionId } = parsed.data;

        // It must be this student's.
        const sub = await paypal<{ custom_id?: string }>(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`);
        if (sub.custom_id !== user.id) {
            return NextResponse.json({ error: 'This subscription belongs to another account.' }, { status: 403 });
        }

        const result = await syncSubscription(serviceClient(), subscriptionId);
        if (!result) return NextResponse.json({ error: 'Unknown subscription.' }, { status: 400 });
        return NextResponse.json({ success: true, status: result.status });
    } catch (err) {
        // PayPal answers 400 for a malformed id and 404 for an unknown one.
        if (err instanceof PayPalError && (err.status === 400 || err.status === 404)) {
            return NextResponse.json({ error: 'Unknown subscription.' }, { status: 400 });
        }
        console.error('activate-subscription error:', err instanceof PayPalError ? JSON.stringify(err.details) : err);
        return NextResponse.json({ error: 'Your payment went through but we could not unlock it yet. Reload in a minute, or contact support.' }, { status: 500 });
    }
}
