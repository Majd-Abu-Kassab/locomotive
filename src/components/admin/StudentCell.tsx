/** A student's name with their email below, or just the email; the user id only if neither is known. */
export default function StudentCell({ name, email, userId }: { name?: string | null; email?: string | null; userId: string }) {
    if (!name && !email) {
        return <span className="text-xs text-secondary" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }} title={userId}>{userId}</span>;
    }
    return (
        <>
            <div className="text-sm" style={{ fontWeight: 600 }}>{name || email}</div>
            {name && email && <div className="text-xs text-secondary" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{email}</div>}
        </>
    );
}
