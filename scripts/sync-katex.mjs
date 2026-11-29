import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "katex", "dist");
const target = join(root, "addon", "content", "vendor", "katex");

function fontNameOf(url) {
  return url
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .split("/")
    .pop();
}

/** 只保留随包拷贝的 woff2，其余 url 改成相对 fonts/ 的路径。 */
function woff2Only(css) {
  return css.replace(/src:([^;}]+)/g, (declaration, value) => {
    const kept = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => /\.woff2\)/.test(part))
      .map((part) =>
        part.replace(
          /url\(([^)]+)\)/,
          (_match, url) => `url(fonts/${fontNameOf(url)})`,
        ),
      );
    return kept.length ? `src:${kept.join(",")}` : declaration;
  });
}

const fonts = (await readdir(join(source, "fonts"))).filter((name) =>
  name.endsWith(".woff2"),
);

await mkdir(join(target, "fonts"), { recursive: true });
await Promise.all(
  fonts.map((name) =>
    copyFile(join(source, "fonts", name), join(target, "fonts", name)),
  ),
);

const css = woff2Only(await readFile(join(source, "katex.min.css"), "utf8"));
await writeFile(join(target, "katex.min.css"), css, "utf8");

const missing = [...css.matchAll(/url\(fonts\/([^)]+)\)/g)]
  .map((match) => match[1])
  .filter((name) => !fonts.includes(name));
if (missing.length) {
  throw new Error(`katex 字体缺失：${missing.join(", ")}`);
}

console.log(
  `katex: katex.min.css 与 ${fonts.length} 个 woff2 已写入 ${relative(root, target)}`,
);
