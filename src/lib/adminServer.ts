import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { createClient as createSupabaseServer } from '@/lib/supabase-server';

// Server only (API routes): uses the service-role key.

/** The service-role client if the caller is a signed-in admin, else null. */
export async function adminClient(): Promise<SupabaseClient | null> {
    const supabase = await createSupabaseServer();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return null;
    const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
    const { data: profile } = await admin.from('profiles').select('admin_role').eq('id', user.id).maybeSingle();
    return profile?.admin_role ? admin : null;
}
