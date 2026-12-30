import { updates } from "./updates";

type Modal = (title: string, body: string) => void;

function openInfo(modal: Modal, title: string, html: string, back: () => void) {
  modal(
    title,
    `<div class="info-page"><button class="to-menu">‹ 都市メニュー</button>${html}</div>`,
  );
  const button = document.querySelector<HTMLButtonElement>(".to-menu");
  if (button) {
    button.onclick = back;
    button.focus();
  }
}

export function showUpdates(modal: Modal, unread: boolean, back: () => void) {
  const cards = updates
    .map(({ date, items }, i) => {
      const [year, month, day] = date.split("-");
      return `<article class="release">
      <time datetime="${date}">${year}年${Number(month)}月${Number(day)}日</time>
      ${unread && i === 0 ? '<span class="new-tag">NEW</span>' : ""}
      ${items
        .map(
          ({ kind, title, text }) => `<section>
        <h3><span data-kind="${kind}">${kind}</span>${title}</h3>
        <p>${text}</p>
      </section>`,
        )
        .join("")}
    </article>`;
    })
    .join("");
  openInfo(modal, "アップデート情報", cards, back);
}

export function showCredits(modal: Modal, back: () => void) {
  const files = [
    ["GPL-3.0-only 全文", "LICENSE.txt"],
    ["CC BY-NC-SA 4.0 全文", "LICENSE-ASSETS.txt"],
    ["第三者ライセンス・著作権表示（MIT）", "THIRD_PARTY_NOTICES.txt"],
  ];
  openInfo(
    modal,
    "クレジット・ライセンス",
    `
    <div class="studio"><small>Easy Cities 3D　企画・制作</small>
    <strong>Poteto-Groove Team</strong>© 2026 Poteto-Groove Team</div>
    <h3>ゲームのプログラム</h3>
    <p>GPL-3.0-only の条件に従って改変・再配布できます。このゲームは無保証です。</p>
    <a href="https://github.com/Poteto-Groove/easy-cities/tree/dev/easy-cities-3d" target="_blank" rel="noopener noreferrer">開発版のソースコードを見る ↗</a>
    <h3>ゲーム素材</h3>
    <p>CC BY-NC-SA 4.0 と明記した独立素材は、作者の表示と同じ条件での共有を守り、非営利で利用できます。ロゴは対象外です。ログインのボタンの「G」は Google LLC の商標です。</p>
    <h3>使用したソフトウェア</h3>
    <p>3D描画に Three.js、街のシミュレーションに Easy Cities 2D のコードを使用しています。</p>
    ${files.map(([label, path]) => `<details><summary>${label}</summary><pre data-file="${path}" tabindex="0"></pre></details>`).join("")}
  `,
    back,
  );
  document.querySelectorAll<HTMLPreElement>(".info-page pre").forEach((pre) => {
    const details = pre.closest("details");
    const file = pre.dataset.file;
    if (!details || !file) return;
    details.ontoggle = async () => {
      if (!details.open || pre.textContent) return;
      pre.textContent = "読み込み中…";
      try {
        const response = await fetch(import.meta.env.BASE_URL + file);
        if (!response.ok || response.headers.get("content-type")?.includes("text/html"))
          throw Error();
        pre.textContent = await response.text();
      } catch {
        pre.textContent = "";
        const link = document.createElement("a");
        link.href = "https://github.com/Poteto-Groove/easy-cities/blob/dev/easy-cities-3d/" + file;
        link.textContent = "読み込めませんでした。リポジトリで確認する ↗";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        pre.append(link);
      }
    };
  });
}
