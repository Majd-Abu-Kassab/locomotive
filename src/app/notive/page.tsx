'use client';

import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import AppLayout from '@/components/AppLayout';
import NotiveApp from '@/components/notive/NotiveApp';
import { useAuth } from '@/contexts/AuthContext';

function Loading() {
    return (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-16)' }}>
            <Loader2 size={32} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} />
        </div>
    );
}

export default function NotivePage() {
    const { user, loading } = useAuth();
    return (
        <AppLayout>
            {/* The page id is in the address (?page=…), read on the client. */}
            <Suspense fallback={<Loading />}>
                {user ? <NotiveApp /> : loading ? <Loading /> : null}
            </Suspense>
        </AppLayout>
    );
}
