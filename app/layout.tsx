import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Inter } from "next/font/google";
import { cookies } from "next/headers";
import { readTheme, THEME_COOKIE } from "@/lib/theme";
import "./globals.css";

// Both are open licensed. They are downloaded when the app is built and served from the app itself.
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter", display: "swap" });
const bricolage = Bricolage_Grotesque({ subsets: ["latin", "latin-ext"], variable: "--font-bricolage", display: "swap" });

export const metadata: Metadata = { title: { default: "InvizoCRM", template: "%s | InvizoCRM" } };
const chosenTheme = async () => readTheme((await cookies()).get(THEME_COOKIE)?.value);

const BAR = { light: "#FFFFFF", dark: "#18181B" };
/** The browser's own bar has the color of the page. */
export async function generateViewport(): Promise<Viewport> {
  const theme = await chosenTheme();
  if (theme !== "device") return { themeColor: BAR[theme] };
  return {
    themeColor: [
      { media: "(prefers-color-scheme: light)", color: BAR.light },
      { media: "(prefers-color-scheme: dark)", color: BAR.dark },
    ],
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const theme = await chosenTheme();
  return (
    <html lang="en" data-theme={theme === "device" ? undefined : theme} className={`${inter.variable} ${bricolage.variable}`}>
      <body>{children}</body>
    </html>
  );
}
