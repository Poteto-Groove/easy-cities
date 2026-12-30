/// <reference types="vite-plus/client" />
import { expect, test } from "vite-plus/test";
import about from "../about.html?raw";
import privacy from "../privacy.html?raw";
import terms from "../terms.html?raw";
import config from "../vite.config.ts?raw";

const PAGES = { about, privacy, terms };

test.each(Object.entries(PAGES))(
  "案内ページ %s を配信し、ゲームとほかの案内を開け、連絡先が分かる",
  (page, text) => {
    expect(config).toContain(`"${page}.html"`);
    const links = [...text.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
    const pages = Object.keys(PAGES).map((each) => `/${each}`);
    for (const path of ["/", ...pages, "mailto:contact@poteto.eat"]) expect(links).toContain(path);
    // サイトの中に、ほかの行き先はない。
    const inside = links.filter((href) => /^\/(?!logo\.svg|src\/)/.test(href));
    expect(inside.filter((href) => href !== "/" && !pages.includes(href))).toEqual([]);
    expect(text).not.toContain(".md");
  },
);
