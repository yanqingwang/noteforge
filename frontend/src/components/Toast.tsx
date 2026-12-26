import { useEffect, useState } from "react";

/** 移动端状态提示：替代常驻状态栏，消息出现 2 秒后淡出（连续的「就绪」不弹出）。 */
export default function Toast({ text, nonce }: { text: string; nonce: number }) {
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
    if (!text || text === "就绪") return;
    setShown(text);
    const t = setTimeout(() => setShown(null), 2000);
    return () => clearTimeout(t);
  }, [nonce, text]);

  if (!shown) return null;
  return <div className="nf-toast" role="status">{shown}</div>;
}
