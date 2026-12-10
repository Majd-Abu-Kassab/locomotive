'use client';

import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import AppLayout from '@/components/AppLayout';
import { useAuth } from '@/contexts/AuthContext';
import MistakesView from './MistakesView';
import './mistakes.css';

// My Mistakes: every question the student got wrong or skipped in a test, to
// go back over (supabase/my-mistakes.sql). Review only.
export default function MistakesPage() {
    const { user } = useAuth();
    return (
        <AppLayout>
            <Suspense fallback={<div className="page-wrapper mk-center"><Loader2 size={32} className="mk-spin" /></div>}>
                <MistakesView userId={user?.id} />
            </Suspense>
        </AppLayout>
    );
}
