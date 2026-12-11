'use client';

import { createContext, useContext, useCallback, useSyncExternalStore, ReactNode } from 'react';

type Theme = 'dark' | 'light';

interface ThemeContextType {
    theme: Theme;
    toggleTheme: () => void;
    setTheme: (t: Theme) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

// The theme lives on <html data-theme>. Pages are static HTML (the server
// doesn't read cookies, so Vercel can serve them without running code), so
// the server can't know it: THEME_SCRIPT in layout.tsx sets the attribute
// from the loco_theme cookie before the page paints, and this reads it back.
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function readTheme(): Theme {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

// The static HTML is rendered as dark; React swaps to the real theme right
// after hydrating, without a mismatch.
const serverTheme = (): Theme => 'dark';

function apply(t: Theme) {
    document.documentElement.setAttribute('data-theme', t);
    document.cookie = `loco_theme=${t}; path=/; max-age=31536000; SameSite=Lax`;
    listeners.forEach(l => l());
}

export function ThemeProvider({ children }: { children: ReactNode }) {
    const theme = useSyncExternalStore(subscribe, readTheme, serverTheme);

    const setTheme = useCallback((t: Theme) => apply(t), []);
    const toggleTheme = useCallback(() => apply(readTheme() === 'dark' ? 'light' : 'dark'), []);

    return (
        <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>
            {children}
        </ThemeContext.Provider>
    );
}

export function useTheme() {
    const ctx = useContext(ThemeContext);
    if (!ctx) throw new Error('useTheme must be used within a ThemeProvider');
    return ctx;
}
