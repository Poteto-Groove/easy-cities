type Update = {
  id: string;
  date: string;
  items: { kind: "新機能" | "改善" | "不具合修正"; title: string; text: string }[];
};

// 新しいお知らせを先頭に追加する。同日でも別の配信には新しい id を付ける。
export const updates: Update[] = [
  {
    id: "2026-12-25-congestion",
    date: "2026-12-25",
    items: [
      {
        kind: "新機能",
        title: "通勤者が集まる道路は渋滞します",
        text: "混んだ道路は通うのに時間がかかり、遠くの住宅が育ちにくくなります。混んだ幹線は維持費も増えます。平行な幹線を途中でもつなぐと、車が分かれます。",
      },
      {
        kind: "新機能",
        title: "バスで道路の混雑を減らせます",
        text: "住宅の近くと職場の近くに駅を置くと、駅ごとに200人までバスで通います。定員を超えた人は車を使います。足りないときは駅を増やしましょう。",
      },
      {
        kind: "改善",
        title: "交通の色分けが実際の混雑に",
        text: "右上のマップ表示から「交通」を選ぶと、車で通う人が多い道路が黄や赤になります。バスの利用者と定員も分かります。",
      },
    ],
  },

  {
    id: "2026-12-25-commuting",
    date: "2026-12-25",
    items: [
      {
        kind: "新機能",
        title: "職場に近い住宅街が育ちます",
        text: "住宅の育ち方が、道路で通える職場までの近さで変わります。遠い街には、近くに業務区や商業区を作るか、大きな道路でつなぎましょう。今いる住民が減ることはありません。",
      },
      {
        kind: "新機能",
        title: "通勤のしやすさを地図で確認",
        text: "右上のマップ表示から「通勤」を選びましょう。緑は通いやすい場所、黄は遠い場所、赤は通えない場所です。赤の理由もマス数で分かります。",
      },
    ],
  },
  {
    id: "2026-12-25-local-streets",
    date: "2026-12-25",
    items: [
      {
        kind: "新機能",
        title: "住宅街に小道が伸びます",
        text: "大きな道路を引いて、周りに家が建つのを待ちましょう。住宅が集まると、月に1本まで小道ができます。建設は無料で、維持費は1マス月3円です。",
      },
      {
        kind: "改善",
        title: "街の形を自分で決めたいときは",
        text: "道路を選び「細街路の自動生成」をオフにできます。以前の街を読み込んだときはオフから始まるので、小道を増やしたいときにオンにしましょう。",
      },
      {
        kind: "不具合修正",
        title: "道路の行き止まりを守ります",
        text: "横に小道ができたあと、大きな道路の先に勝手に道が伸びることがあったので直しました。",
      },
      {
        kind: "新機能",
        title: "オフィス街で働き口を増やそう",
        text: "住宅が増えなくなったら、資金欄を押して働き口を確認しましょう。求人が足りないときは「業務区」を指定するとオフィスが育ちます。",
      },
    ],
  },
  {
    id: "2026-12-24-first-city",
    date: "2026-12-24",
    items: [
      {
        kind: "新機能",
        title: "みなと市を空から眺めよう",
        text: "右ドラッグで街をぐるりと見渡せます。日付横のボタンで夜に切り替えて、家々の明かりや道路を走る車を眺めてみましょう。",
      },
      {
        kind: "改善",
        title: "街の次の目標が分かります",
        text: "左上の都市名を押すと、人口や黒字が何か月続いたかを確認できます。まずは人口3,000人と6か月連続の黒字を目指しましょう。",
      },
    ],
  },
];

const key = "easy-cities-3d-news";
export function createBulletin(latest = updates[0].id) {
  let status: string | null = null;
  try {
    status = localStorage.getItem(key);
  } catch {
    // ブラウザが保存を拒否しても、このページでは既読にできる。
  }
  const save = (value: string) => {
    status = value;
    try {
      localStorage.setItem(key, value);
    } catch {
      // メモリ上の状態を維持する。
    }
  };
  return {
    get unread() {
      return status !== latest;
    },
    announce() {
      if (status === latest || status === "shown:" + latest) return false;
      save("shown:" + latest);
      return true;
    },
    markRead() {
      save(latest);
    },
  };
}
