const paths = {
  menu: "M4 6h16M4 12h16M4 18h16",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  home: "M3 10l9-7 9 7v11H3zM9 21v-8h6v8",
  layers: "M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  graph: "M4 20V10M11 20V4M18 20v-7",
  close: "M5 5l14 14M19 5L5 19",
  people: "M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 20v-2q0-5 7-5t7 5v2M17 4q6 3 0 6M19 14q3 1 3 6",
  smile: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M8 14q4 6 8 0M8 9v1M16 9v1",
  coin: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M8 7l4 5 4-5M9 13h6M9 16h6M12 12v6",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2M12 21v2M1 12h2M21 12h2M4 4l1 1M19 19l1 1M4 20l1-1M19 5l1-1",
  moon: "M21 14A10 10 0 0 1 10 3a10 10 0 1 0 11 11",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3l-1 2M12 17v.1",
  rotate: "M4 4v6h6M4 10a8.5 8.5 0 1 1 1 7",
};
export type IconName = keyof typeof paths;
export const icon = (name: IconName) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;

// 小さな等角投影の建設アイコン
function block(x: number, y: number, w: number, h: number, c: string) {
  return `<g transform="translate(${x} ${y})"><path fill="${c}" d="M0 0l${w} -${w / 2}v-${h}l-${w} -${w / 2} -${w} ${w / 2}v${h}z"/><path opacity=".2" fill="#113151" d="M0 0l${w} -${w / 2}v-${h}l-${w} ${w / 2}z"/><path fill="white" opacity=".38" d="M0 -${h}l${w} -${w / 2} -${w} -${w / 2} -${w} ${w / 2}z"/></g>`;
}
const windows = (x: number, y: number, n: number) =>
  Array.from(
    { length: n },
    (_, i) => `<path d="M${x} ${y - 5 * i}l6 3" stroke="#fff" stroke-width="2.4"/>`,
  ).join("");
const tree = (x: number, y: number) =>
  `<path d="M${x} ${y}v-12" stroke="#926040" stroke-width="3"/><ellipse cx="${x}" cy="${y - 13}" rx="7" ry="10" fill="#53b441"/><ellipse cx="${x - 2}" cy="${y - 16}" rx="4" ry="6" fill="#95d93b"/>`;
const tiles = [
  '<path fill="#66768b" d="M2 29L32 11l14 8-30 18z"/><path stroke="#fff" stroke-width="2" stroke-dasharray="6 4" d="M9 33L39 15"/>',
  block(23, 37, 14, 13, "#ffeaba") +
    '<path fill="#ee6844" d="M5 18L20 9l13-4 11 11-16 9z"/><path fill="#fff4d5" d="M6 19l11-6 10 12z"/><path stroke="#916144" stroke-width="5" d="M16 25v9"/>' +
    tree(38, 38),
  block(28, 35, 12, 26, "#418cca") +
    windows(19, 16, 2) +
    block(15, 39, 9, 14, "#48b9cf") +
    windows(8, 25, 2),
  block(33, 27, 5, 22, "#eb7851") +
    block(21, 33, 5, 22, "#ec8155") +
    block(23, 40, 17, 11, "#ffb529") +
    windows(10, 25, 1),
  block(24, 38, 16, 19, "#e6e8f1") +
    '<path fill="#f45160" d="M13 18h5v4h4v5h-4v4h-5v-4H9v-5h4z"/><path d="M27 20l10-5m-10 11 10-5" stroke="#5c9db7" stroke-width="3"/>',
  tree(14, 34) + tree(27, 26) + tree(35, 38),
  block(24, 38, 17, 7, "#ffd256") +
    block(24, 30, 12, 8, "#f58e3e") +
    block(24, 22, 7, 13, "#bb85db"),
  '<rect x="4" y="28" width="32" height="11" fill="#415069" rx="5"/><path fill="#ffb414" d="M5 29V17h8V7h15v12h6v10z"/><path fill="#40607b" d="M16 10h9v10h-9z"/><path fill="#f18c28" d="M31 33l7-14 5 17-13 4z"/>',
  block(24, 40, 16, 5, "#d6e9f2") +
    block(27, 34, 11, 17, "#4cb4db") +
    block(19, 36, 9, 25, "#286dbb") +
    '<path d="M14 9v24m9-24v24m10-19v16" stroke="#dbf8ff" stroke-width="2"/>',
];
export const art = (i: number) =>
  `<svg viewBox="0 0 48 46" aria-hidden="true">${block(24, 45, 22, 4, i === 0 ? "#c8d5d9" : "#87ce66")}${tiles[i]}</svg>`;
