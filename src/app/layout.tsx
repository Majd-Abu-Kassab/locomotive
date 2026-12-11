import type { Metadata } from "next";
import { SupabaseProvider } from "@/contexts/SupabaseContext";
import { AuthProvider } from "@/contexts/AuthContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { ToastProvider } from "@/components/Toast";
import { MemotiveProvider } from "@/contexts/MemotiveContext";
import MemotiveRoot from "@/components/memotive/MemotiveRoot";
import SingleSessionGuard from "@/components/SingleSessionGuard";
import ActivityHeartbeat from "@/components/ActivityHeartbeat";
import { Analytics } from "@vercel/analytics/react";
import "katex/dist/katex.min.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "LOCOMOTIVE - IMAT Exam Preparation",
  description: "Premium Learning Management System for IMAT exam preparation. Master Biology, Chemistry, Physics, Mathematics, Logic, and more.",
};

// Sets <html data-theme> from the loco_theme cookie before the page paints,
// so the right theme shows with no flash. The theme is done here, in the
// browser, rather than by reading the cookie on the server: reading cookies
// in this layout would make every page render on the server for every
// request, instead of being static HTML Vercel serves without running code.
// suppressHydrationWarning on <html> is for this attribute, which React
// didn't render.
const THEME_SCRIPT = `try{document.documentElement.setAttribute('data-theme',/(?:^|;\\s*)loco_theme=light(?:;|$)/.test(document.cookie)?'light':'dark')}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <ThemeProvider>
          <SupabaseProvider>
            <AuthProvider>
              <ToastProvider>
                <MemotiveProvider>
                  <SingleSessionGuard />
                  <ActivityHeartbeat />
                  {children}
                  <MemotiveRoot />
                </MemotiveProvider>
              </ToastProvider>
            </AuthProvider>
          </SupabaseProvider>
        </ThemeProvider>
        <Analytics />
      </body>
    </html>
  );
}
