import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Todo app",
  description: "Todos for the Agent, over MCP",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
