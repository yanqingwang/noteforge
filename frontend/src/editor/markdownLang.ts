/** 应用统一的 markdown 解析配置：GFM + `==高亮==` 扩展 */
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { Highlight } from "./highlightSyntax";

export const mdLanguage = () => markdown({ extensions: [GFM, Highlight] });
