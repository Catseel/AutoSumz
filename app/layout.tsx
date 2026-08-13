import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "墨鉴｜长篇小说人物侧写工坊",
  description: "从长篇小说中提取人物外貌、衣着、能力与经历，生成带原文证据的阶段性完整侧写。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
  openGraph: {
    title: "墨鉴｜长篇小说人物侧写工坊",
    description: "沿章节追踪人物变化，让每个 AI 判断都有原文依据。",
    type: "website",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "墨鉴｜长篇小说人物侧写工坊" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "墨鉴｜长篇小说人物侧写工坊",
    description: "沿章节追踪人物变化，让每个 AI 判断都有原文依据。",
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
