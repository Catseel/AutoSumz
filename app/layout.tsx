import type { Metadata } from "vinext/shims/metadata";
import "./globals.css";

export const metadata: Metadata = {
  title: "墨鉴｜长篇小说人物侧写工坊",
  description: "批量精读小说与长文本，实时提取人物外貌、衣着、能力与经历，并保存可追溯的阶段侧写。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
  openGraph: {
    title: "墨鉴｜长篇小说人物侧写工坊",
    description: "跨书稿追踪人物变化，保存历史、实时进度与原文证据。",
    type: "website",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "墨鉴｜长篇小说人物侧写工坊" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "墨鉴｜长篇小说人物侧写工坊",
    description: "跨书稿追踪人物变化，保存历史、实时进度与原文证据。",
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
