/** お金の表示用フォーマット（IRAQ-AI のレビュー確認用。マージしない） */
export function formatMoney(value: number): string {
  const rounded = Math.round(value);
  const digits = String(rounded);
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits[i];
  }
  return "¥" + out;
}
