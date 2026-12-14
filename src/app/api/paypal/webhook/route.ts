import { NextRequest, NextResponse } from 'next/server';
import { paypal, PayPalError, serviceClient, syncSubscription } from '@/lib/paypal';

// POST /api/paypal/webhook
// PayPal calls this on renewals, cancellations and failed payments. Each
// call is checked with PayPal first; then the subscription is re-read from
// PayPal, so events that arrive late or twice can't leave a wrong state.
//
// Register it in the PayPal developer dashboard (sandbox and live apps) with:
//   PAYMENT.SALE.COMPLETED, BILLING.SUBSCRIPTION.ACTIVATED,
//   BILLING.SUBSCRIPTION.CANCELLED, BILLING.SUBSCRIPTION.SUSPENDED,
//   BILLING.SUBSCRIPTION.EXPIRED, BILLING.SUBSCRIPTION.PAYMENT.FAILED,
//   BILLING.SUBSCRIPTION.RE-ACTIVATED, BILLING.SUBSCRIPTION.UPDATED
// and put its id in PAYPAL_WEBHOOK_ID.
export async function POST(req: NextRequest) {
    const webhookId = process.env.PAYPAL_WEBHOOK_ID;
    if (!webhookId) {
        console.error('PayPal webhook: PAYPAL_WEBHOOK_ID is not set');
        return NextResponse.json({ error: 'Not configured' }, { status: 500 });
    }

    let event: { event_type?: string; resource?: Record<string, unknown> };
    const raw = await req.text();
    try {
        event = JSON.parse(raw);
    } catch {
        return NextResponse.json({ error: 'Bad body' }, { status: 400 });
    }

    try {
        const h = req.headers;
        const check = await paypal<{ verification_status?: string }>('/v1/notifications/verify-webhook-signature', {
            method: 'POST',
            body: {
                auth_algo: h.get('paypal-auth-algo'),
                cert_url: h.get('paypal-cert-url'),
                transmission_id: h.get('paypal-transmission-id'),
                transmission_sig: h.get('paypal-transmission-sig'),
                transmission_time: h.get('paypal-transmission-time'),
                webhook_id: webhookId,
                webhook_event: event,
            },
        });
        if (check.verification_status !== 'SUCCESS') {
            return NextResponse.json({ error: 'Signature not verified' }, { status: 400 });
        }
    } catch (err) {
        console.error('PayPal webhook verify error:', err instanceof PayPalError ? JSON.stringify(err.details) : err);
        return NextResponse.json({ error: 'Signature not verified' }, { status: 400 });
    }

    const type = event.event_type ?? '';
    const resource = event.resource ?? {};
    // Sale events name the subscription in billing_agreement_id; subscription events are the subscription.
    const subscriptionId = type.startsWith('PAYMENT.SALE.')
        ? (resource.billing_agreement_id as string | undefined)
        : type.startsWith('BILLING.SUBSCRIPTION.') ? (resource.id as string | undefined) : undefined;

    // Course-part orders and other events need nothing here.
    if (!subscriptionId) return NextResponse.json({ received: true });

    try {
        await syncSubscription(serviceClient(), subscriptionId);
        return NextResponse.json({ received: true });
    } catch (err) {
        console.error('PayPal webhook sync error:', type, subscriptionId, err instanceof PayPalError ? JSON.stringify(err.details) : err);
        // Non-2xx makes PayPal retry later.
        return NextResponse.json({ error: 'Sync failed' }, { status: 500 });
    }
}
