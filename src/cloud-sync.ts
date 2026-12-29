/**
 * 端末の街とクラウドの街の同期（仕様 docs/tasks/14-cloud-save.md の5章）。
 * 画面には触れない。通信、時刻、街の入れ替えは Host で受け取る。
 */
import { City, type OpenedFile } from "./city";
import type { Api, Download, Failure, Me, Reason, Summary } from "./cloud-api";
import { MAX_SAVE_BYTES } from "./cloud-api";
import { addSending, readNote, tie, writeNote, type CloudLink } from "./cloud-link";
import { outlineOf, packSave, unpackSave } from "./cloud-save";

const MINUTE = 60_000;
const DAY = 86_400_000;
/** 変わっていれば送る間隔と、変わっていないときに調べ直す間隔。 */
export const SYNC_INTERVAL = 5 * MINUTE;
const RETRY_MAX = 60 * MINUTE;

export type SyncHost = {
  api: Api;
  /** 同期に要る機能が、ブラウザにあるか。 */
  available: () => boolean;
  /** このタブが、保存と同期をしてよいか。 */
  holds: () => boolean;
  city: () => City;
  /** 保存が済んだ街を、画面に出す。 */
  replace: (city: City) => void;
  /** ミリ秒。 */
  now: () => number;
  /** 画面が見えているか。隠れている間は、変わっていない街を調べ直さない。 */
  visible: () => boolean;
  /** 表示を更新する。 */
  changed: () => void;
};

/** 選んでもらうまで、同期を止めているもの。account は、そのときのアカウントの目印。 */
export type Prompt = { account: string } &
  /**
   * 端末の街とクラウドの街のどちらで続けるか。クラウドだけが進んだ、両方が進んだ、
   * ひも付いていない街がある、別のアカウントの街がある。
   */
  (
    | { kind: "ahead" | "diverged" | "untied" | "other-account"; generation: number; save: Summary }
    /** クラウドに街がない。端末の街を送るか。 */
    | { kind: "send"; why: "deleted" | "other-account"; generation: number }
    /** 街を入れ替えた。クラウドの2つの街の、どちらを残すか。 */
    | { kind: "keep"; latest: Summary; kept: Summary }
  );
/** 見せている選択と、今の選択が同じ街についてのものか。 */
const subject = (prompt: Prompt | null) =>
  prompt &&
  JSON.stringify(
    prompt.kind === "keep"
      ? [prompt.account, prompt.latest.generation, prompt.kept.generation]
      : [prompt.account, prompt.generation],
  );

/** device は、端末に保存できないとき。送った後に閉じると、届いたか分からなくなるので送らない。 */
export type SyncReason = Reason | "device";
export type SyncStatus =
  | { kind: "signed-out"; expired: boolean }
  | {
      kind: "unsupported" | "checking" | "syncing" | "choose" | "choose-keep" | "empty" | "blocked";
    }
  /** at は最後に同期した時刻（ミリ秒）。 */
  | { kind: "synced"; at: number }
  | { kind: "waiting"; at: number | null }
  /** until は次に試す時刻（ミリ秒）。1日の上限のときだけ。 */
  | { kind: "failed"; reason: SyncReason; until: number | null };

/** 街を入れ替える前に調べた、クラウドの街の残し方。 */
export type ReplacePlan =
  /** ひも付いていない。クラウドには関係しない。 */
  | { kind: "local" }
  /** クラウドに街がない。 */
  | { kind: "empty" }
  /** 残してある街はない。今のクラウドの街を残す。stale は、最後の分を同期できなかったか。 */
  | { kind: "keep"; latest: Summary; stale: boolean }
  | { kind: "choose"; latest: Summary; kept: Summary; stale: boolean }
  /** 確かめられない。端末の街だけを替え、つながってから選んでもらう。 */
  | { kind: "later" };

export type SwapFault = "newer" | "broken" | "changed" | "closed" | "device" | Reason;
/** lost は、元に戻せずに端末から消えた「前の街」。 */
export type SwapResult = { done: true } | { done: false; fault: SwapFault; lost?: string };
export type OpenResult = { done: true; city: City } | { done: false; fault: SwapFault };

export class CloudSync {
  me: Me | null = null;
  prompt: Prompt | null = null;
  private phase: "idle" | "checking" | "signed-out" | "unknown" | "ready" = "idle";
  private expired = false;
  private sending = false;
  private asking = false;
  private failure: SyncReason | null = null;
  private tries = 0;
  /** 次に自動で試す時刻。 */
  private nextAt = 0;
  /** クラウドの世代を最後に確かめた時刻。 */
  private checkedAt = 0;
  /** 1日の上限に達した。次の日（UTC）まで送らない。 */
  private hold: { reason: Reason; until: number } | null = null;
  /** 上限に達した人。別の人に替わったら、待たない。 */
  private owner: string | null = null;
  /** ログアウトした回数。その前に始めた確認の返事を、使わないため。 */
  private exits = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private jobs = 0;
  private readonly host: SyncHost;

  constructor(host: SyncHost) {
    this.host = host;
  }

  // ---- 状態 ----

  get ready(): boolean {
    return this.phase === "ready";
  }

  /** 端末の街が、最後に同期した街から変わっているか。 */
  get dirty(): boolean {
    const city = this.host.city();
    return !city.link || city.link.base === null || city.link.base !== city.fingerprint();
  }

  /** 端末の街が続けている世代が、クラウドの最新か。 */
  private get current(): boolean {
    const { link } = this.host.city();
    const { me } = this;
    return link?.account === me?.account && link?.generation === me?.generation;
  }

  get status(): SyncStatus {
    const { me, phase, prompt } = this;
    if (phase === "idle" || phase === "signed-out")
      return { kind: "signed-out", expired: this.expired };
    if (phase === "checking") return { kind: "checking" };
    if (!this.host.available()) return { kind: "unsupported" };
    if (City.saveBlocked) return { kind: "blocked" };
    if (this.sending) return { kind: "syncing" };
    if (this.asking) return { kind: "checking" };
    if (prompt) return { kind: prompt.kind === "keep" ? "choose-keep" : "choose" };
    if (this.held) return { kind: "failed", ...this.held };
    if (this.failure) return { kind: "failed", reason: this.failure, until: null };
    if (!me) return { kind: "checking" };
    if (!me.save && me.generation > 0) return { kind: "empty" };
    const known = this.current && this.host.city().link?.base !== null;
    const at = known && me.save ? me.save.savedAt * 1000 : null;
    return at !== null && !this.dirty ? { kind: "synced", at } : { kind: "waiting", at };
  }

  private get held(): { reason: Reason; until: number } | null {
    if (this.hold && this.hold.until <= this.host.now()) this.hold = null;
    return this.hold;
  }

  /** 1つずつ順に行う。前の処理が送っている間に、次の処理が街やひも付けを変えない。 */
  private run<T>(job: () => Promise<T>): Promise<T> {
    this.jobs++;
    const result = this.tail.then(job).finally(() => {
      this.jobs--;
      this.host.changed();
    });
    this.tail = result.catch(() => {});
    return result;
  }

  /** 始めた処理が、すべて終わるのを待つ。 */
  async settled(): Promise<void> {
    while (this.jobs) await this.tail;
  }

  // ---- 始める、続ける、離れる ----

  /** 遊べるようになったとき。ログインしたことのない端末では通信しない。 */
  start(): Promise<void> {
    this.me = null;
    this.prompt = null;
    this.phase = readNote().signedIn ? "checking" : "signed-out";
    return this.phase === "checking" ? this.refresh() : Promise.resolve();
  }

  /** アカウントとクラウドの街を確かめ直し、送るか、選んでもらうかを決める。 */
  refresh(): Promise<void> {
    if (!this.me) this.phase = "checking";
    return this.run(() => this.check());
  }

  /** 決まった間隔で呼ばれる。時刻が来ていて、変わっていれば送る。 */
  poll(): void {
    if (this.jobs || this.prompt || !this.host.holds() || this.host.now() < this.nextAt) return;
    if (this.phase === "unknown" || this.outdated) void this.run(() => this.check());
    else if (this.ready) void this.run(() => this.decide());
  }

  /** 送るものがない間も、ほかの端末が進めていないかを、ときどき確かめる。 */
  private get outdated(): boolean {
    const { host, me } = this;
    return (
      me !== null &&
      host.visible() &&
      host.available() &&
      host.now() - this.checkedAt >= SYNC_INTERVAL &&
      (!this.dirty || (me.save === null && me.generation > 0))
    );
  }

  /** 画面を離れるとき。5分たっていなくても、変わっていれば送る。間に合わなければ、次に開いたときに送る。 */
  leave(): void {
    if (this.jobs || this.prompt || !this.ready || this.held || !this.host.holds()) return;
    void this.run(() => this.decide(true));
  }

  /** 「今すぐ同期」。1日の上限に達している間は送らない。 */
  async syncNow(): Promise<void> {
    if (!this.held) await this.refresh();
  }

  /** 街を開き直したか、入れ替えた。 */
  cityChanged(): void {
    if (this.ready) void this.run(() => this.decide());
  }

  private async check(): Promise<void> {
    const { exits } = this;
    this.asking = true;
    this.host.changed();
    const result = await this.host.api.me();
    this.asking = false;
    if (exits !== this.exits) return;
    if (!result.ok) return this.failed(result);
    this.signedIn(result.value);
    await this.decide();
  }

  /** 登録した直後にも呼ぶ。 */
  private signedIn(me: Me): void {
    if (me.account !== this.owner) this.hold = null;
    this.owner = me.account;
    this.me = me;
    this.checkedAt = this.host.now();
    this.phase = "ready";
    this.expired = false;
    this.clearFailure();
    writeNote({ signedIn: true });
  }

  registered(me: Me): Promise<void> {
    this.signedIn(me);
    return this.run(() => this.decide());
  }

  /** ログアウトした。街のひも付けは残し、別の人がログインしたときに見分ける。 */
  signedOut(expired: boolean): void {
    this.exits++;
    this.me = null;
    this.prompt = null;
    this.phase = "signed-out";
    this.expired = expired;
    this.hold = null;
    this.clearFailure();
    writeNote({ signedIn: false });
    this.host.changed();
  }

  /** 退会した。消えたアカウントの目印を、端末の街から外す。 */
  forget(): void {
    const city = this.host.city();
    if (city.link && city.link.account === this.me?.account) {
      city.link = null;
      city.save();
    }
    this.signedOut(false);
  }

  private clearFailure(): void {
    this.failure = null;
    this.tries = 0;
  }

  /** 失敗の種類ごとに、次に試す時刻を決める。端末の街と保存には触れない。 */
  private failed(failure: { reason: SyncReason; retryAfter?: number }): void {
    const { reason, retryAfter } = failure;
    if (reason === "signed-out") return this.signedOut(readNote().signedIn);
    if (!this.me) this.phase = "unknown";
    const now = this.host.now();
    this.failure = reason;
    this.nextAt = now + Math.min(MINUTE * 2 ** this.tries, RETRY_MAX);
    this.tries++;
    if (reason === "daily-limit" || reason === "sync-limit") {
      const wait = retryAfter === undefined ? DAY - (now % DAY) : retryAfter * 1000;
      this.hold = { reason, until: now + Math.min(wait, DAY) };
      this.nextAt = this.hold.until;
    }
  }

  // ---- 送るか、選んでもらうかを決める ----

  private async decide(leaving = false): Promise<void> {
    const { host, me } = this;
    if (!me || !host.available() || !host.holds()) return;
    // 送らなかったときに、すぐには調べ直さない。
    this.nextAt = host.now() + MINUTE;
    // 読めない街を守っている間は、画面の街を端末の街として扱わない。
    if (City.saveBlocked) return;
    this.prompt = null;
    const { generation, save } = me;
    // 前に送った街が、応答を受け取れなかっただけで届いていた。
    if (save && host.city().link?.generation !== generation) this.accept(save.hash, me);
    const { link } = host.city();
    const { account } = me;
    // ひも付けを読めなかった街は、どのアカウントのものか分からないので、自動では送らない。
    if (!link || !link.account) {
      if (save) this.prompt = { kind: "untied", account, generation, save };
      else if (generation > 0) this.prompt = { kind: "send", why: "deleted", account, generation };
      else if (link) this.prompt = { kind: "send", why: "other-account", account, generation };
      else {
        host.city().link = tie(me.account, 0);
        await this.send(leaving);
      }
    } else if (link.account !== me.account) {
      const kind = "other-account";
      this.prompt = save
        ? { kind, account, generation, save }
        : { kind: "send", why: kind, account, generation };
    } else if (link.generation !== generation) {
      if (save)
        this.prompt = { kind: this.dirty ? "diverged" : "ahead", account, generation, save };
      else this.prompt = { kind: "send", why: "deleted", account, generation };
    } else if (!save) {
      // 世代が進んでいれば、街を消したことを知っている端末。送ると選ばれるまで送らない。
      // 選んだのに届いていなければ、印か、送ろうとした記録が残っている。
      const chosen = link.keep || link.sending.some(({ earlier }) => !earlier);
      if (generation === 0 || chosen) await this.sendFresh(leaving);
    } else if (link.replaced) await this.askKeep(leaving);
    else if (this.dirty) await this.send(leaving);
  }

  /** 街を入れ替えた後で、残してある街があるかを調べる。なければ選ぶものがないので、そのまま送る。 */
  private async askKeep(leaving: boolean): Promise<void> {
    const { me } = this;
    const found = await this.findKept();
    if (!found || !me) return;
    const { latest, kept } = found;
    if (kept) this.prompt = { kind: "keep", account: me.account, latest, kept };
    else if (this.relink({ keep: true, replaced: false })) await this.send(leaving);
  }

  private async findKept(): Promise<{ latest: Summary; kept: Summary | null } | null> {
    const { me } = this;
    if (!me) return null;
    const result = await this.host.api.saves(me.account);
    if (this.me !== me) return null;
    if (!result.ok) {
      if (result.reason === "account-changed") await this.switched();
      else this.failed(result);
      return null;
    }
    const latest: Summary | undefined = result.value[0];
    // 調べている間に別の端末が進めた。次に確かめ直す。
    if (!latest || latest.generation !== me.save?.generation) {
      this.failed({ reason: "unavailable" });
      this.me = null;
      this.phase = "unknown";
      return null;
    }
    return { latest, kept: result.value.find((save) => save.kept) ?? null };
  }

  /** ひも付けの一部を変えて保存する。保存できなければ、元に戻す。 */
  private relink(change: Partial<CloudLink>): boolean {
    const city = this.host.city();
    const before = city.link;
    if (!before) return false;
    city.link = { ...before, ...change };
    if (city.save()) return true;
    city.link = before;
    this.failed({ reason: "device" });
    return false;
  }

  /** 別のタブで、別の人がログインした。覚えている内容を捨てて、確かめ直す。 */
  private async switched(): Promise<void> {
    const { exits } = this;
    const old = this.me?.account;
    this.me = null;
    this.phase = "checking";
    const result = await this.host.api.me();
    if (exits !== this.exits) return;
    if (!result.ok) return this.failed(result);
    // 同じ人なのに断られた。送り直しを繰り返さず、間をあける。
    if (result.value.account === old) {
      this.signedIn(result.value);
      return this.failed({ reason: "unavailable" });
    }
    this.signedIn(result.value);
    await this.decide();
  }

  // ---- 送る ----

  /** クラウドに街がないときに送る。残す街がないので、残し方の選択も要らない。 */
  private async sendFresh(leaving: boolean): Promise<void> {
    // 上限で待っている間は、送ると選んだ印を消さない。
    if (!this.held && this.relink({ keep: false, replaced: false })) await this.send(leaving);
  }

  /** クラウドに街がないときに、送ると選ばれた。今は送れなくても、後で送るために印を残す。 */
  private async sendChosen(): Promise<void> {
    if (this.relink({ keep: true, replaced: false })) await this.sendFresh(false);
  }

  private async send(leaving: boolean): Promise<void> {
    const { host, me } = this;
    if (!me || this.held) return;
    this.sending = true;
    host.changed();
    try {
      await this.upload(me, leaving);
    } catch {
      this.failed({ reason: "unavailable" });
    } finally {
      this.sending = false;
    }
  }

  private async upload(me: Me, leaving: boolean): Promise<void> {
    const { host } = this;
    const city = host.city();
    const before = city.link;
    if (!before) return;
    const base = city.fingerprint();
    const outline = outlineOf(city);
    const { body, hash } = await packSave(city.toFile(new Date(host.now())));
    if (body.length > MAX_SAVE_BYTES) return this.failed({ reason: "too-large" });
    // 圧縮している間に、街を替えたか、別のタブに譲った。
    if (host.city() !== city || city.link !== before || !host.holds()) {
      this.nextAt = host.now();
      return;
    }
    // 送る前に端末へ残す。応答を受け取れずに閉じても、届いていたかが分かる。
    if (!this.relink(addSending(before, hash, base))) return;
    const { generation, keep } = before;
    const result = await host.api.put(
      me.account,
      generation,
      { body, hash, outline },
      { keep, leaving },
    );
    // 譲ったかログアウトした後は使わない。次に開いたときに、残した hash から続ける。
    if (!host.holds() || this.me !== me) return;
    if (result.ok) {
      const { generation: next, savedAt } = result.value;
      const save = { ...outline, hash, kept: false, generation: next, savedAt };
      this.me = { ...me, generation: next, save };
      this.accept(hash, this.me);
    } else if (result.reason === "conflict" && result.latest) {
      this.me = { ...me, ...result.latest };
      if (!result.latest.save || !this.accept(result.latest.save.hash, this.me))
        await this.decide();
    } else if (result.reason === "account-changed") await this.switched();
    else this.failed(result);
  }

  /** 送った街が届いていた。その世代から続け、送った後に遊んだ分は未同期として残す。 */
  private accept(hash: string, me: Me): boolean {
    const city = this.host.city();
    const { link } = city;
    const sent = link?.sending.find((each) => each.hash === hash);
    if (!link || !sent || link.account !== me.account) return false;
    city.link = {
      ...link,
      generation: me.generation,
      base: sent.base,
      sending: [],
      // 印は、届いた街と一緒に付いた。届いたのが入れ替える前の街なら、次の街を送るときに付ける。
      keep: sent.earlier === true && link.keep,
    };
    // 書けなくても、端末には送る前の hash が残っている。
    city.save();
    this.clearFailure();
    this.checkedAt = this.host.now();
    this.nextAt = this.checkedAt + SYNC_INTERVAL;
    return true;
  }

  // ---- 選んだ結果 ----

  /** 画面に見せている選択が、今も同じか。見せた後で、クラウドの街かアカウントが変わることがある。 */
  shows(seen: Prompt | null): boolean {
    return subject(seen) === subject(this.prompt);
  }

  /** 端末の街で続ける。クラウドに街があれば、印を付けて残す。送れなくても、選んだことは残る。 */
  chooseDevice(seen = this.prompt): Promise<boolean> {
    return this.run(async () => {
      const { me, prompt } = this;
      if (!me || !prompt || prompt.kind === "keep" || !this.shows(seen)) return false;
      const city = this.host.city();
      const before = city.link;
      city.link = { ...tie(me.account, prompt.generation), keep: true };
      if (!city.save()) {
        city.link = before;
        return false;
      }
      this.prompt = null;
      if (prompt.kind === "send") await this.sendChosen();
      else await this.send(false);
      return true;
    });
  }

  /** クラウドの街で続ける。端末の街は「前の街」に残し、残せなければ替えない。 */
  chooseCloud(wanted: () => boolean, seen = this.prompt): Promise<SwapResult> {
    return this.run(async () => {
      const { prompt, me } = this;
      if (!me || !prompt || !("save" in prompt) || !this.shows(seen))
        return { done: false, fault: "changed" };
      const got = await this.host.api.save(me.account);
      if (this.me !== me) return { done: false, fault: "changed" };
      if (!got.ok) return { done: false, fault: await this.explain(got) };
      // 見比べた街と違う街には替えない。
      if (
        got.value.generation !== prompt.generation ||
        got.value.summary.hash !== prompt.save.hash
      ) {
        await this.check();
        return { done: false, fault: "changed" };
      }
      const opened = await open(got.value);
      if (!opened.done) return opened;
      if (!wanted()) return { done: false, fault: "closed" };
      const link = tie(me.account, prompt.generation);
      return this.swap(opened.city, { ...link, base: opened.city.fingerprint() });
    });
  }

  /** 入れ替えた街を送る。keepLatest なら今のクラウドの街を、そうでなければ前に残した街を残す。 */
  chooseKeep(keepLatest: boolean, seen = this.prompt): Promise<boolean> {
    return this.run(async () => {
      if (this.prompt?.kind !== "keep" || !this.shows(seen)) return false;
      if (!this.relink({ keep: keepLatest, replaced: false })) return false;
      this.prompt = null;
      await this.send(false);
      return true;
    });
  }

  /** 端末の街を送らないことにする。次からは聞かない。別のアカウントの街なら、ひも付けを変えない。 */
  decline(seen = this.prompt): boolean {
    const { me, prompt } = this;
    if (!me || prompt?.kind !== "send" || prompt.why !== "deleted" || !this.shows(seen))
      return false;
    const city = this.host.city();
    const before = city.link;
    city.link = tie(me.account, prompt.generation);
    if (!city.save()) {
      city.link = before;
      return false;
    }
    this.prompt = null;
    this.host.changed();
    return true;
  }

  /** クラウドの街を消した後、端末の街をもう一度送る。 */
  sendAgain(): Promise<boolean> {
    return this.run(async () => {
      const { me } = this;
      if (!me || me.save || !this.current || City.saveBlocked) return false;
      await this.sendChosen();
      return !!this.me?.save;
    });
  }

  /** 街と履歴を消す。端末の街は残し、送ると選ばれるまで送らない。seen は、消すことを確かめたときの値。 */
  deleteCloud(
    seen = this.me,
  ): Promise<{ done: true } | { done: false; fault: "changed" | Reason }> {
    return this.run(async () => {
      const { me, host } = this;
      if (!me) return { done: false, fault: "signed-out" };
      if (me.account !== seen?.account || me.generation !== seen.generation)
        return { done: false, fault: "changed" };
      const result = await host.api.deleteSave(me.account, me.generation);
      if (!result.ok) {
        const fault = await this.explain(result);
        return { done: false, fault: fault === "conflict" ? "changed" : fault };
      }
      this.me = { ...me, generation: result.value, save: null };
      this.prompt = null;
      const city = host.city();
      if (!City.saveBlocked && (!city.link || city.link.account === me.account)) {
        city.link = tie(me.account, result.value);
        // 書けなければ、次に開いたときに、消したことを知らない端末として聞く。
        city.save();
      }
      return { done: true };
    });
  }

  /** 失敗の理由を画面に返す。アカウントか世代が変わっていれば、先に確かめ直す。 */
  async explain(failure: Failure): Promise<Reason> {
    const { reason } = failure;
    if (reason === "signed-out") this.signedOut(true);
    else if (reason === "account-changed") await this.switched();
    else if (reason === "conflict" || reason === "no-save") await this.check();
    return reason;
  }

  // ---- 履歴 ----

  /** 履歴から戻せるか。どちらの街で続けるかを選ぶ前には戻さない。 */
  get canRestore(): boolean {
    const { me, prompt } = this;
    return !prompt && me?.save != null && this.current && !this.host.city().link?.replaced;
  }

  history(): Promise<{ ok: true; saves: Summary[] } | { ok: false; reason: Reason }> {
    return this.run(async () => {
      if (!this.me) return { ok: false, reason: "signed-out" };
      const result = await this.host.api.saves(this.me.account);
      if (!result.ok) return { ok: false, reason: await this.explain(result) };
      return { ok: true, saves: result.value };
    });
  }

  /** 履歴の街を読む。まだ何も替えない。 */
  openHistory(generation: number): Promise<OpenResult> {
    return this.run(async () => {
      if (!this.me) return { done: false, fault: "signed-out" };
      const got = await this.host.api.save(this.me.account, generation);
      if (!got.ok) return { done: false, fault: await this.explain(got) };
      return open(got.value);
    });
  }

  /** 今の街を「前の街」に残し、選んだ街を新しい世代として送る。 */
  restore(next: City): Promise<SwapResult> {
    return this.run(async () => {
      if (!this.canRestore) return { done: false, fault: "changed" };
      const result = this.swap(next, this.host.city().link);
      if (result.done) await this.decide();
      return result;
    });
  }

  private swap(next: City, link: CloudLink | null): SwapResult {
    const { host } = this;
    if (City.saveBlocked || !host.holds()) return { done: false, fault: "device" };
    next.link = link;
    const { done, lost } = City.swap(host.city(), next);
    if (!done) return { done, fault: "device", ...(lost !== undefined && { lost }) };
    this.prompt = null;
    host.replace(next);
    return { done };
  }

  // ---- 新しい都市、ファイル、前の街 ----

  /** 端末の街を別の街に替える前に呼ぶ。未同期の分を先に送り、クラウドに残す街を調べる。 */
  prepareReplace(): Promise<ReplacePlan> {
    return this.run(async () => {
      const { host } = this;
      const { link } = host.city();
      if (!link || !host.available()) return { kind: "local" };
      if (this.phase === "idle" || this.phase === "signed-out") return { kind: "later" };
      await this.check();
      // 送った分が、応答だけ失われて届いていることがある。
      if (this.me && this.failure === "unavailable") await this.check();
      // 別のアカウントの街を替えるときは、ひも付けを引き継がない。
      if (this.me && this.me.account !== link.account) return { kind: "local" };
      // 前の入れ替えの選択が残っている。まとめて選んでもらう。
      if (this.prompt?.kind === "keep") return { ...this.prompt, kind: "choose", stale: true };
      if (!this.me || this.prompt || !this.current) return { kind: "later" };
      if (!this.me.save) return { kind: "empty" };
      const found = await this.findKept();
      if (!found) return { kind: "later" };
      const { latest, kept } = found;
      const stale = this.dirty;
      return kept ? { kind: "choose", latest, kept, stale } : { kind: "keep", latest, stale };
    });
  }

  /** 替えた後の街に付けるひも付け。keepLatest は、choose のときに選んだもの。 */
  linkFor(plan: ReplacePlan, keepLatest: boolean): CloudLink | null {
    const { link } = this.host.city();
    if (!link || plan.kind === "local") return null;
    const sending = link.sending.map((sent) => ({ ...sent, earlier: true as const }));
    if (plan.kind === "later") return { ...link, sending, keep: false, replaced: true };
    const keep = plan.kind === "keep" || (plan.kind === "choose" && keepLatest);
    return { ...link, sending, keep, replaced: false };
  }
}

async function open({ body, summary }: Download): Promise<OpenResult> {
  const text = await unpackSave(body, summary.hash);
  if (text === null) return { done: false, fault: "broken" };
  const opened: OpenedFile = City.fromFile(text);
  if ("fault" in opened) return { done: false, fault: opened.fault };
  return { done: true, city: opened.city };
}
