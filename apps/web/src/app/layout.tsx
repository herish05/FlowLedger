import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import localFont from 'next/font/local';
import { isLang, LANG_COOKIE, LANGS } from '@/lib/i18n/core';
import { Providers } from './providers';
import './globals.css';

// Fonts are part of the app (src/app/fonts), so a build never depends on Google Fonts being reachable.
// `unicode-range` makes the browser download a script only when the page really shows it.
const inter = localFont({ src: './fonts/inter-latin.woff2', weight: '100 900', variable: '--font-inter', display: 'swap' });
const rupee = localFont({
  src: './fonts/inter-rupee.woff2',
  weight: '100 900',
  variable: '--font-rupee',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [{ prop: 'unicode-range', value: 'U+20B9' }],
});
const devanagari = localFont({
  src: './fonts/noto-devanagari.woff2',
  weight: '100 900',
  variable: '--font-deva',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: 'unicode-range', value: 'U+900-97F, U+1CD0-1CF9, U+200C-200D, U+25CC, U+A830-A839, U+A8E0-A8FF' }],
});
const gurmukhi = localFont({
  src: './fonts/noto-gurmukhi.woff2',
  weight: '100 900',
  variable: '--font-guru',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: 'unicode-range', value: 'U+A01-A76, U+262C' }],
});

export const metadata: Metadata = {
  title: { default: 'FlowLedger', template: '%s · FlowLedger' },
  description: 'Trust people. Protect your money. Grow your business.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0b1b3f',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const stored = (await cookies()).get(LANG_COOKIE)?.value;
  const lang = isLang(stored) ? stored : null;
  return (
    <html lang={LANGS.find((x) => x.code === (lang ?? 'en'))!.htmlLang} className={`${inter.variable} ${rupee.variable} ${devanagari.variable} ${gurmukhi.variable}`}>
      <body className="min-h-dvh font-sans antialiased">
        <Providers lang={lang}>{children}</Providers>
      </body>
    </html>
  );
}
