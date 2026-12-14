import { NextResponse } from 'next/server';
import { createClient as createSupabaseServer } from '@/lib/supabase-server';
import { paypal, PayPalError, serviceClient, syncSubscription } from '@/lib/paypal';

// POST /api/paypal/cancel-subscription
// Cancels the signed-in student's running subscription. Access stays until
// the end of the month already paid.
export async function POST() {
    try {
        const supabase = await createSupabaseServer();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });

        const admin = serviceClient();
        const { data: subs, error } = await admin.from('subscriptions')
            .select('paypal_subscription_id')
            .eq('user_id', user.id)
            .in('status', ['ACTIVE', 'SUSPENDED', 'APPROVED']);
        if (error) throw new Error(error.message);
        if (!subs?.length) return NextResponse.json({ error: 'No running subscription to cancel.' }, { status: 404 });

        for (const s of subs) {
            try {
                await paypal(`/v1/billing/subscriptions/${encodeURIComponent(s.paypal_subscription_id)}/cancel`, {
                    method: 'POST',
                    body: { reason: 'Cancelled by the student in LOCOMOTIVE' },
                });
            } catch (err) {
                // 422: already cancelled at PayPal; the sync below catches up.
                if (!(err instanceof PayPalError && err.status === 422)) throw err;
            }
            await syncSubscription(admin, s.paypal_subscription_id);
        }
        return NextResponse.json({ success: true });
    } catch (err) {
        console.error('cancel-subscription error:', err instanceof PayPalError ? JSON.stringify(err.details) : err);
        return NextResponse.json({ error: 'Could not cancel. Please try again, or cancel it in your PayPal account.' }, { status: 500 });
    }
}
