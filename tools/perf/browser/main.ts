import { FIXTURES } from "../cities";
import { install } from "./probe";
import { measureCity, prepare, seed, type Plan, type Result } from "./scenes";

const FULL: Plan = { warmups: 3, samples: 20, laps: 3, viewMs: 5000 };
const QUICK: Plan = { warmups: 0, samples: 2, laps: 1, viewMs: 500 };
const query = new URLSearchParams(location.search);
const only = query.get("only");
const ids = FIXTURES.map(({ id }) => id).filter((id) => !only || id === only);
const at = Number(query.get("at") ?? 0);

const send = (path: string, body: unknown) =>
  fetch(path, { method: "POST", body: JSON.stringify(body) });

function environment() {
  const canvas = document.querySelector("canvas");
  const gl = canvas?.getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const gpu: unknown = gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
  return {
    browser: navigator.userAgent,
    gpu: typeof gpu === "string" ? gpu : "不明",
    screen: `${innerWidth}×${innerHeight}（倍率 ${devicePixelRatio}）`,
    canvas: `${canvas?.width}×${canvas?.height}`,
  };
}

async function run(id: string): Promise<void> {
  // 裏に回るとコマが止まり、値が使えなくなる。
  let hidden = document.hidden;
  document.addEventListener("visibilitychange", () => (hidden ||= document.hidden));
  // 途中で画面が消えるとコマが止まる。ページを離れると自動で解除される。
  await navigator.wakeLock.request("screen");
  const title = (text: string) => (document.title = `${at + 1}/${ids.length} ${id} ${text}`);
  title("都市の準備");
  const city = prepare(id);
  seed(city.saved);
  install();
  await import("../../../src/play");
  const result: Result = await measureCity(city, query.has("quick") ? QUICK : FULL, title);
  if (hidden) throw new Error("計測中にページが裏に回りました");
  await send("/result", { ...result, environment: environment() });
  query.set("at", String(at + 1));
  location.search = query.toString();
}

function start(): void {
  const id = ids[at];
  run(id).catch(async (error: unknown) => {
    const text = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
    document.title = `失敗：${text}`;
    await send("/error", `${id} ${text}`);
  });
}

if (!ids.length) document.title = `${only}という都市はありません`;
else if (at >= ids.length) {
  document.title = "計測が終わりました";
  document.body.textContent = "計測が終わりました。このページは閉じて構いません。";
  await send("/done", null);
} else if (at > 0) start();
else {
  const button = document.createElement("button");
  button.id = "perf-start";
  button.textContent = "計測を始める（終わるまで、このページを前面に出したままにする）";
  button.style.cssText = "position:fixed;inset:0;margin:auto;height:4em;width:32em";
  button.onclick = () => {
    button.remove();
    start();
  };
  document.body.append(button);
}
