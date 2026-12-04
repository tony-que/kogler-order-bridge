import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kogler Order Bridge",
  description: "Kogler Inc purchase orders from QuickBooks Online, entered as Kogler Industries sales orders in Odoo.",
  robots: { index: false, follow: false },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
