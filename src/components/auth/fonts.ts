import { Fraunces, Instrument_Sans } from 'next/font/google';
import localFont from 'next/font/local';

// The fonts of the client's sign-in design (see scripts/build-signin.mjs),
// for the account pages built with AuthShell.
export const displayFont = Fraunces({
    subsets: ['latin'],
    style: ['normal', 'italic'],
    axes: ['opsz'],
    variable: '--font-loco-display',
    display: 'swap',
});

export const sansFont = Instrument_Sans({
    subsets: ['latin'],
    variable: '--font-loco-sans',
    display: 'swap',
});

// The handwriting ("fill in your future"), taken from the client's file.
export const handFont = localFont({
    src: '../../../public/embed/signin/locohand.woff2',
    variable: '--font-loco-hand',
    display: 'swap',
});

export const authFontClasses = `${displayFont.variable} ${sansFont.variable} ${handFont.variable}`;
