import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import { Inter, Noto_Sans_Devanagari, Noto_Sans_Gurmukhi } from 'next/font/google';
import { isLang, LANG_COOKIE, LANGS } from '@/lib/i18n/core';
import { Providers } from './providers';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
// Hindi and Punjabi UI text; also used for customer names in those scripts.
const devanagari = Noto_Sans_Devanagari({ subsets: ['devanagari'], weight: ['400', '500', '600', '700'], variable: '--font-deva', display: 'swap' });
const gurmukhi = Noto_Sans_Gurmukhi({ subsets: ['gurmukhi'], weight: ['400', '500', '600', '700'], variable: '--font-guru', display: 'swap' });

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
    <html lang={LANGS.find((x) => x.code === (lang ?? 'en'))!.htmlLang} className={`${inter.variable} ${devanagari.variable} ${gurmukhi.variable}`}>
      <body className="min-h-dvh font-sans antialiased">
        <Providers lang={lang}>{children}</Providers>
      </body>
    </html>
  );
}
