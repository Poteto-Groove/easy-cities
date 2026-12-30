/**
 * データベースの操作（仕様 docs/tasks/14-cloud-save.md の2・5・6章）。
 *
 * SQL は SQLite で動く書き方に限る。更新は、読んでから書く2回の処理にせず、
 * 条件付きの SQL を1つの batch（1つのトランザクション）に入れ、変わった行数で成否を決める。
 * 時刻（UNIX 秒）と乱数は、必ず引数で受け取る。
 */

export type Value = string | number | null;

export interface Result<T> {
  results: T[];
  /** size_after は、データベース全体の大きさ（バイト）。 */
  meta: { changes: number; size_after: number };
}

export interface Statement {
  bind(...values: Value[]): Statement;
  all<T>(): Promise<Result<T>>;
}

/** D1 のうち、ここで使う部分だけ。ほかの SQLite でも、この形で包めば動く。 */
export interface Database {
  prepare(sql: string): Statement;
  batch<T>(statements: Statement[]): Promise<Result<T>[]>;
}

export const PROVIDERS = ["google", "discord", "github"] as const;
export type Provider = (typeof PROVIDERS)[number];

const MINUTE = 60;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** 確認待ちの期限と、本人確認をやり直さなくてよい時間。 */
export const CONFIRM_SECONDS = 10 * MINUTE;
export const SESSION_SECONDS = 180 * DAY;
export const SYNCS_PER_DAY = 300;
/** D1 の無料プランの、1つのデータベースの上限。 */
export const CAPACITY_BYTES = 500_000_000;
const SESSION_IDLE_SECONDS = 30 * DAY;
const JOURNAL_SECONDS = 8 * DAY;
const GENERATIONS = 5;
const HISTORY_INTERVAL = HOUR;

export interface Session {
  hash: string;
  accountId: string;
  tag: string;
  usedAt: number;
  verifiedAt: number;
}

export interface Outline {
  population: number;
  money: number;
  month: number;
  mapSize: number;
  hash: string;
}

export interface Summary extends Outline {
  generation: number;
  savedAt: number;
  /** 食い違いで選ばれず、残してある街。 */
  kept: boolean;
}

export interface Me {
  account: string;
  providers: Provider[];
  /** 次の保存で If-Match に使う世代。最新のセーブの番号と違うことがある。 */
  generation: number;
  save: Summary | null;
}

/** ログインを止めた理由（migrations/0002_suspended.sql）。 */
export type Suspension = "account" | "load" | "exploit" | "law";

export interface Pending {
  purpose: "register" | "link";
  provider: Provider;
  subject: string;
  sessionHash: string | null;
}

interface SummaryRow extends Record<"generation" | "population" | "money" | "month", number> {
  saved_at: number;
  kept: number;
  map_size: number;
  hash: string;
}

export interface JournalRow {
  seq: number;
  kind: "register" | "leave" | "link" | "unlink" | "delete-save";
  account_id: string;
  provider: Provider | null;
  subject: string | null;
  at: number;
}

/** 復元の前に控えるもの（仕様6章）。 */
export interface Backup {
  accounts: Record<
    "id" | "created_at" | "generation" | "sync_day" | "sync_count" | "suspended",
    Value
  >[];
  identities: Record<"provider" | "subject" | "account_id" | "linked_at", Value>[];
  journal: JournalRow[];
}

export type PutResult =
  | { status: "ok"; generation: number }
  | { status: "conflict"; generation: number; save: Summary | null }
  | { status: "limited" };

const SUMMARY = "generation, saved_at, kept, population, money, month, map_size, hash";
const JOURNAL = "SELECT seq, kind, account_id, provider, subject, at FROM journal ORDER BY seq";
const LATEST = `SELECT ${SUMMARY} FROM saves WHERE account_id = ?1 ORDER BY generation DESC LIMIT 1`;

const summary = (row: SummaryRow): Summary => ({
  generation: row.generation,
  savedAt: row.saved_at,
  kept: row.kept === 1,
  population: row.population,
  money: row.money,
  month: row.month,
  mapSize: row.map_size,
  hash: row.hash,
});

/**
 * セーブの中身は16進の文字列で受け渡し、保存するときは unhex でバイト列に戻す。
 * D1 はバイト列を1バイトずつの数値の配列に直して送り、同じ形で返す。大きな街では配列の変換が重い。
 */
export function toHex(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & { toHex?: () => string };
  if (native.toHex) return native.toHex();
  let text = "";
  for (const byte of bytes) text += byte.toString(16).padStart(2, "0");
  return text;
}

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const native = Uint8Array as { fromHex?: (text: string) => Uint8Array<ArrayBuffer> };
  if (native.fromHex) return native.fromHex(text);
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** 無料枠を使い切ったためのエラーなら、その種類。D1 はエラーの番号を返さないので、文で見分ける。 */
export function limitOf(error: unknown): "daily-limit" | "storage-full" | null {
  const text = error instanceof Error ? error.message : "";
  if (/free tier daily row (read|write) limit/.test(text)) return "daily-limit";
  if (/maximum DB size|maximum account storage limit/.test(text)) return "storage-full";
  return null;
}

export class Store {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  #sql(sql: string, ...values: Value[]): Statement {
    return this.#db.prepare(sql).bind(...values);
  }

  async #first<T>(sql: string, ...values: Value[]): Promise<T | undefined> {
    return (await this.#sql(sql, ...values).all<T>()).results[0];
  }

  // ---- ログイン ----

  /** 止められた人のセッションは、行が残っていても使えない。 */
  async session(hash: string, now: number): Promise<Session | undefined> {
    return this.#first<Session>(
      `SELECT s.token_hash AS hash, s.account_id AS accountId, a.tag AS tag,
              s.used_at AS usedAt, s.verified_at AS verifiedAt
       FROM sessions s JOIN accounts a ON a.id = s.account_id
       WHERE s.token_hash = ?1 AND s.used_at > ?2 AND s.created_at > ?3 AND a.suspended IS NULL`,
      hash,
      now - SESSION_IDLE_SECONDS,
      now - SESSION_SECONDS,
    );
  }

  /** 最後に使った時刻の更新は、1日1回まで。 */
  async touch(session: Session, now: number): Promise<void> {
    if (now - session.usedAt < DAY) return;
    await this.#sql(
      "UPDATE sessions SET used_at = ?2 WHERE token_hash = ?1 AND used_at = ?3",
      session.hash,
      now,
      session.usedAt,
    ).all();
  }

  /** 登録済みならログインさせ、このブラウザの前のセッションと確認待ちを消す。未登録か、止められていれば何も変えない。 */
  async login(
    login: { provider: Provider; subject: string; newHash: string },
    old: { sessionHash: string | null; pendingHash: string | null },
    now: number,
  ): Promise<boolean> {
    const created = "EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?2)";
    const [inserted] = await this.#db.batch([
      this.#sql(
        `INSERT INTO sessions (token_hash, account_id, created_at, used_at, verified_at)
         SELECT ?1, i.account_id, ?4, ?4, ?4 FROM identities i JOIN accounts a ON a.id = i.account_id
         WHERE i.provider = ?2 AND i.subject = ?3 AND a.suspended IS NULL`,
        login.newHash,
        login.provider,
        login.subject,
        now,
      ),
      this.#sql(
        `DELETE FROM sessions WHERE token_hash = ?1 AND ${created}`,
        old.sessionHash,
        login.newHash,
      ),
      this.#sql(
        `DELETE FROM pending WHERE token_hash = ?1 AND ${created}`,
        old.pendingHash,
        login.newHash,
      ),
    ]);
    return inserted.meta.changes > 0;
  }

  /** ログインを止められていれば、その理由。止める手順は docs/tasks/14-cloud-save-suspend.md。 */
  async suspension(provider: Provider, subject: string): Promise<Suspension | null> {
    const row = await this.#first<{ suspended: Suspension | null }>(
      `SELECT a.suspended FROM identities i JOIN accounts a ON a.id = i.account_id
       WHERE i.provider = ?1 AND i.subject = ?2`,
      provider,
      subject,
    );
    return row?.suspended ?? null;
  }

  /**
   * 今のアカウントに登録済みのログイン先で確認できたときだけ、確認済みの新しいセッションに替える。
   * 前のトークンが盗まれていても、確認した後は使えない。待っていた追加は引き継ぐ。
   */
  async verify(
    sessionHash: string,
    newHash: string,
    provider: Provider,
    subject: string,
    now: number,
  ): Promise<boolean> {
    const created = "EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?2)";
    const [inserted] = await this.#db.batch([
      this.#sql(
        `INSERT INTO sessions (token_hash, account_id, created_at, used_at, verified_at)
         SELECT ?2, account_id, ?5, ?5, ?5 FROM sessions WHERE token_hash = ?1
         AND account_id = (SELECT i.account_id FROM identities i JOIN accounts a ON a.id = i.account_id
                           WHERE i.provider = ?3 AND i.subject = ?4 AND a.suspended IS NULL)`,
        sessionHash,
        newHash,
        provider,
        subject,
        now,
      ),
      this.#sql(
        `UPDATE pending SET session_hash = ?2 WHERE session_hash = ?1 AND ${created}`,
        sessionHash,
        newHash,
      ),
      this.#sql(`DELETE FROM sessions WHERE token_hash = ?1 AND ${created}`, sessionHash, newHash),
    ]);
    return inserted.meta.changes > 0;
  }

  async logout(sessionHash: string | null, pendingHash: string | null): Promise<void> {
    await this.#db.batch([
      this.#sql("DELETE FROM sessions WHERE token_hash = ?1", sessionHash),
      this.#sql("DELETE FROM pending WHERE token_hash = ?1", pendingHash),
    ]);
  }

  /** 今の端末も含めて、すべての端末からログアウトする。要求の途中で失効したセッションからは、何も消さない。 */
  async logoutAll(session: Session): Promise<void> {
    await this.#sql(
      "DELETE FROM sessions WHERE account_id = (SELECT account_id FROM sessions WHERE token_hash = ?1)",
      session.hash,
    ).all();
  }

  // ---- 登録、追加、解除、退会 ----

  async owner(provider: Provider, subject: string): Promise<string | undefined> {
    const row = await this.#first<{ id: string }>(
      "SELECT account_id AS id FROM identities WHERE provider = ?1 AND subject = ?2",
      provider,
      subject,
    );
    return row?.id;
  }

  async providers(accountId: string): Promise<Provider[]> {
    const { results } = await this.#sql(
      "SELECT provider FROM identities WHERE account_id = ?1 ORDER BY provider",
      accountId,
    ).all<{ provider: Provider }>();
    return results.map((row) => row.provider);
  }

  async addPending(hash: string, pending: Pending, now: number): Promise<void> {
    await this.#sql(
      `INSERT INTO pending (token_hash, purpose, provider, subject, session_hash, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      hash,
      pending.purpose,
      pending.provider,
      pending.subject,
      pending.sessionHash,
      now + CONFIRM_SECONDS,
    ).all();
  }

  /** 確認待ちを使い、アカウント、ログイン先、セッション、記録をまとめて作る。どれかができなければ何も作らない。 */
  async register(
    pendingHash: string,
    old: string | null,
    made: { id: string; tag: string; sessionHash: string },
    now: number,
  ): Promise<Provider | undefined> {
    const created = "EXISTS (SELECT 1 FROM accounts WHERE id = ?2)";
    const results = await this.#db.batch<{ provider: Provider }>([
      this.#sql(
        `INSERT INTO accounts (id, tag, created_at, generation, sync_day, sync_count)
         SELECT ?3, ?4, ?5, 0, 0, 0 FROM pending p
         WHERE p.token_hash = ?1 AND p.purpose = 'register' AND p.expires_at > ?5 AND p.session_hash IS ?2
           AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.provider = p.provider AND i.subject = p.subject)`,
        pendingHash,
        old,
        made.id,
        made.tag,
        now,
      ),
      this.#sql(
        `INSERT INTO identities (provider, subject, account_id, linked_at)
         SELECT provider, subject, ?2, ?3 FROM pending WHERE token_hash = ?1 AND ${created}`,
        pendingHash,
        made.id,
        now,
      ),
      // 本人確認をしたのは、確認待ちを作ったとき。
      this.#sql(
        `INSERT INTO sessions (token_hash, account_id, created_at, used_at, verified_at)
         SELECT ?3, ?2, ?4, ?4, expires_at - ?5 FROM pending WHERE token_hash = ?1 AND ${created}`,
        pendingHash,
        made.id,
        made.sessionHash,
        now,
        CONFIRM_SECONDS,
      ),
      this.#sql(
        `INSERT INTO journal (kind, account_id, provider, subject, at)
         SELECT 'register', ?2, provider, subject, ?3 FROM pending WHERE token_hash = ?1 AND ${created}`,
        pendingHash,
        made.id,
        now,
      ),
      this.#sql(`DELETE FROM sessions WHERE token_hash = ?1 AND ${created}`, old, made.id),
      this.#sql(
        `DELETE FROM pending WHERE token_hash = ?1
         OR (provider, subject) IN (SELECT provider, subject FROM identities WHERE account_id = ?2)`,
        pendingHash,
        made.id,
      ),
      this.#sql("SELECT provider FROM identities WHERE account_id = ?1", made.id),
    ]);
    return results[6].results[0]?.provider;
  }

  /** 確認待ちのログイン先を、始めたときと同じセッションのアカウントに足す。足す内容は確認待ちの行だけで決める。 */
  async link(pendingHash: string, sessionHash: string, now: number): Promise<boolean> {
    const from = `FROM pending p JOIN sessions s ON s.token_hash = p.session_hash
      WHERE p.token_hash = ?1 AND p.purpose = 'link' AND p.expires_at > ?3
        AND p.session_hash = ?2 AND s.verified_at >= ?3 - ${CONFIRM_SECONDS}
        AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.provider = p.provider AND i.subject = p.subject)
        AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.account_id = s.account_id AND i.provider = p.provider)`;
    const results = await this.#db.batch([
      this.#sql(
        `INSERT INTO journal (kind, account_id, provider, subject, at)
         SELECT 'link', s.account_id, p.provider, p.subject, ?3 ${from}`,
        pendingHash,
        sessionHash,
        now,
      ),
      this.#sql(
        `INSERT INTO identities (provider, subject, account_id, linked_at)
         SELECT p.provider, p.subject, s.account_id, ?3 ${from}`,
        pendingHash,
        sessionHash,
        now,
      ),
      this.#sql("DELETE FROM pending WHERE token_hash = ?1", pendingHash),
    ]);
    return results[1].meta.changes > 0;
  }

  /**
   * 残りが2つ以上のときだけ外す。数の確認と解除は1つの SQL で行う。
   * keepOthers でなければ、外せたときに、ほかの端末をすべてログアウトさせる。
   */
  async unlink(
    session: Session,
    provider: Provider,
    keepOthers: boolean,
    now: number,
  ): Promise<boolean> {
    const where = `WHERE account_id = ?1 AND provider = ?2
      AND (SELECT count(*) FROM identities WHERE account_id = ?1) >= 2
      AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?3 AND account_id = ?1
                  AND verified_at >= ?4 - ${CONFIRM_SECONDS})`;
    const values = [session.accountId, provider, session.hash, now];
    const results = await this.#db.batch([
      this.#sql(
        `INSERT INTO journal (kind, account_id, provider, subject, at)
         SELECT 'unlink', account_id, provider, subject, ?4 FROM identities ${where}`,
        ...values,
      ),
      // 外す前に、外せる条件を同じ式で確かめる。
      ...(keepOthers
        ? []
        : [
            this.#sql(
              `DELETE FROM sessions WHERE account_id = ?1 AND token_hash <> ?3
               AND EXISTS (SELECT 1 FROM identities ${where})`,
              ...values,
            ),
          ]),
      this.#sql(`DELETE FROM identities ${where}`, ...values),
    ]);
    return results[results.length - 1].meta.changes > 0;
  }

  /** 退会。ログイン先、セッション、確認待ち、セーブは、外部キーで一緒に消える。 */
  async leave(session: Session, now: number): Promise<boolean> {
    const verified = `EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?2 AND account_id = ?1
      AND verified_at >= ?3 - ${CONFIRM_SECONDS})`;
    const values = [session.accountId, session.hash, now];
    const results = await this.#db.batch([
      this.#sql(
        `INSERT INTO journal (kind, account_id, at) SELECT 'leave', ?1, ?3 WHERE ${verified}`,
        ...values,
      ),
      // 別のブラウザに残る、同じログイン先の確認待ちも消す。
      this.#sql(
        `DELETE FROM pending WHERE (provider, subject) IN
         (SELECT provider, subject FROM identities WHERE account_id = ?1) AND ${verified}`,
        ...values,
      ),
      this.#sql(`DELETE FROM accounts WHERE id = ?1 AND ${verified}`, ...values),
    ]);
    return results[2].meta.changes > 0;
  }

  // ---- セーブ ----

  async me(session: Session): Promise<Me> {
    const [account, identities, latest] = await this.#db.batch<Record<string, unknown>>([
      this.#sql("SELECT generation FROM accounts WHERE id = ?1", session.accountId),
      this.#sql(
        "SELECT provider FROM identities WHERE account_id = ?1 ORDER BY provider",
        session.accountId,
      ),
      this.#sql(LATEST, session.accountId),
    ]);
    const saves = latest.results as unknown as SummaryRow[];
    return {
      account: session.tag,
      providers: identities.results.map((row) => row.provider as Provider),
      generation: account.results[0].generation as number,
      save: saves.length ? summary(saves[0]) : null,
    };
  }

  async saves(accountId: string): Promise<Summary[]> {
    const { results } = await this.#sql(
      `SELECT ${SUMMARY} FROM saves WHERE account_id = ?1 ORDER BY generation DESC`,
      accountId,
    ).all<SummaryRow>();
    return results.map(summary);
  }

  /** 番号を省くと最新。etag は次の保存に使う世代で、セーブの番号とは別。 */
  async save(
    accountId: string,
    generation: number | null,
  ): Promise<{ summary: Summary; etag: number; body: Uint8Array<ArrayBuffer> } | undefined> {
    const row = await this.#first<SummaryRow & { etag: number; body: string }>(
      `SELECT ${SUMMARY}, (SELECT generation FROM accounts WHERE id = ?1) AS etag, hex(body) AS body
       FROM saves WHERE account_id = ?1 AND (?2 IS NULL OR generation = ?2)
       ORDER BY generation DESC LIMIT 1`,
      accountId,
      generation,
    );
    return row && { summary: summary(row), etag: row.etag, body: fromHex(row.body) };
  }

  /**
   * 世代が expected のときだけ保存し、世代を1増やす。
   * どの文も「世代が expected で、今日の回数が残っている」ことを条件にし、accounts は最後に更新する。
   * 途中で別の保存が割り込むことはなく、条件が外れていれば全部の文が何もしない。
   */
  async put(
    accountId: string,
    expected: number,
    outline: Outline,
    body: Uint8Array,
    /** 今のクラウドの街に印を付けて残す（食い違いで端末の街を選んだとき）。 */
    keep: boolean,
    now: number,
  ): Promise<PutResult> {
    const today = Math.floor(now / DAY);
    const ready = `id = ?1 AND generation = ?2 AND (sync_day <> ?3 OR sync_count < ${SYNCS_PER_DAY})`;
    const guard = `EXISTS (SELECT 1 FROM accounts WHERE ${ready})`;
    const key = [accountId, expected, today];
    const history =
      "SELECT generation FROM saves WHERE account_id = ?1 AND kept = 0 ORDER BY generation DESC";
    const results = await this.#db.batch<Record<string, unknown>>([
      ...(keep
        ? [
            // 前に残した街は消す。履歴に戻すと、1時間おきの並びが崩れる。
            this.#sql(
              `DELETE FROM saves WHERE account_id = ?1 AND kept = 1 AND ${guard}
               AND generation < (SELECT max(generation) FROM saves WHERE account_id = ?1)`,
              ...key,
            ),
            this.#sql(
              `UPDATE saves SET kept = 1 WHERE account_id = ?1
               AND generation = (SELECT max(generation) FROM saves WHERE account_id = ?1) AND ${guard}`,
              ...key,
            ),
          ]
        : []),
      // 間引き。今届いた街を最新とし、その1つ前が、さらに1つ前から1時間たっていなければ消す。
      this.#sql(
        `DELETE FROM saves WHERE account_id = ?1 AND ${guard}
         AND generation = (${history} LIMIT 1)
         AND saved_at < ${HISTORY_INTERVAL} + (SELECT saved_at FROM saves WHERE account_id = ?1 AND kept = 0
                                               ORDER BY generation DESC LIMIT 1 OFFSET 1)`,
        ...key,
      ),
      // 今届いた街を足して5世代になるように、古いものを消す。
      this.#sql(
        `DELETE FROM saves WHERE account_id = ?1 AND kept = 0 AND ${guard}
         AND generation <= (${history} LIMIT 1 OFFSET ${GENERATIONS - 1})`,
        ...key,
      ),
      this.#sql(
        `INSERT INTO saves (account_id, generation, saved_at, kept, population, money, month, map_size, hash, body)
         SELECT id, generation + 1, ?4, 0, ?5, ?6, ?7, ?8, ?9, unhex(?10) FROM accounts WHERE ${ready}`,
        ...key,
        now,
        outline.population,
        outline.money,
        outline.month,
        outline.mapSize,
        outline.hash,
        toHex(body),
      ),
      this.#sql(
        `UPDATE accounts SET generation = generation + 1, sync_day = ?3,
           sync_count = CASE WHEN sync_day = ?3 THEN sync_count + 1 ELSE 1 END
         WHERE ${ready}`,
        ...key,
      ),
      this.#sql("SELECT generation FROM accounts WHERE id = ?1", accountId),
      this.#sql(LATEST, accountId),
    ]);
    const [updated, account, latest] = results.slice(-3);
    if (updated.meta.changes > 0) return { status: "ok", generation: expected + 1 };
    const generation = account.results[0]?.generation as number | undefined;
    if (generation === expected) return { status: "limited" };
    const saves = latest.results as unknown as SummaryRow[];
    return {
      status: "conflict",
      generation: generation ?? 0,
      save: saves.length ? summary(saves[0]) : null,
    };
  }

  /** 街と履歴をすべて消し、世代を1増やす。消す街がなければ何も書かない（書き込みの枠を使わせない）。 */
  async deleteSaves(
    accountId: string,
    expected: number,
    now: number,
  ): Promise<Exclude<PutResult, { status: "limited" }>> {
    const guard = "EXISTS (SELECT 1 FROM accounts WHERE id = ?1 AND generation = ?2)";
    const state = async () => {
      const [account, latest] = await this.#db.batch<Record<string, unknown>>([
        this.#sql("SELECT generation FROM accounts WHERE id = ?1", accountId),
        this.#sql(LATEST, accountId),
      ]);
      const saves = latest.results as unknown as SummaryRow[];
      return {
        generation: (account.results[0]?.generation as number | undefined) ?? 0,
        save: saves.length ? summary(saves[0]) : null,
      };
    };
    const before = await state();
    if (before.generation !== expected) return { status: "conflict", ...before };
    if (!before.save) return { status: "ok", generation: expected };
    const results = await this.#db.batch([
      this.#sql(
        `INSERT INTO journal (kind, account_id, at) SELECT 'delete-save', ?1, ?3 WHERE ${guard}`,
        accountId,
        expected,
        now,
      ),
      this.#sql(`DELETE FROM saves WHERE account_id = ?1 AND ${guard}`, accountId, expected),
      this.#sql(
        "UPDATE accounts SET generation = generation + 1 WHERE id = ?1 AND generation = ?2",
        accountId,
        expected,
      ),
    ]);
    if (results[2].meta.changes > 0) return { status: "ok", generation: expected + 1 };
    return { status: "conflict", ...(await state()) };
  }

  // ---- 1時間ごとの確認（表全体を調べる。利用者の操作からは呼ばない） ----

  async size(): Promise<number> {
    return (await this.#db.prepare("SELECT 1").all()).meta.size_after;
  }

  async purge(now: number): Promise<void> {
    await this.#db.batch([
      this.#sql("DELETE FROM pending WHERE expires_at <= ?1", now),
      this.#sql(
        "DELETE FROM sessions WHERE used_at <= ?1 OR created_at <= ?2",
        now - SESSION_IDLE_SECONDS,
        now - SESSION_SECONDS,
      ),
      this.#sql("DELETE FROM journal WHERE at <= ?1", now - JOURNAL_SECONDS),
    ]);
  }

  /**
   * 超えている段階のうち、まだ知らせていないものに印を付けて返す。超えていない段階の印は外す。
   * since より前の印は古いものとして外す（1日ごとに数え直す値で使う）。
   */
  async claimAlerts(kind: string, levels: number[], since: number, now: number): Promise<number[]> {
    const list = JSON.stringify(levels);
    const results = await this.#db.batch<{ level: number }>([
      this.#sql(
        `DELETE FROM alerts WHERE kind = ?1
         AND (sent_at < ?2 OR level NOT IN (SELECT value FROM json_each(?3)))`,
        kind,
        since,
        list,
      ),
      this.#sql(
        `INSERT INTO alerts (kind, level, sent_at) SELECT ?1, value, ?2 FROM json_each(?3) WHERE true
         ON CONFLICT DO NOTHING RETURNING level`,
        kind,
        now,
        list,
      ),
    ]);
    return results[1].results.map((row) => row.level);
  }

  async releaseAlerts(kind: string, levels: number[]): Promise<void> {
    await this.#sql(
      "DELETE FROM alerts WHERE kind = ?1 AND level IN (SELECT value FROM json_each(?2))",
      kind,
      JSON.stringify(levels),
    ).all();
  }

  // ---- 復元（仕様6章）。API を止めてから、手順書に沿って運営が使う。経路からは呼ばない ----

  async backup(): Promise<Backup> {
    const [accounts, identities, journal] = await this.#db.batch<Record<string, unknown>>([
      this.#db.prepare(
        "SELECT id, created_at, generation, sync_day, sync_count, suspended FROM accounts",
      ),
      this.#db.prepare("SELECT provider, subject, account_id, linked_at FROM identities"),
      this.#db.prepare(JOURNAL),
    ]);
    return {
      accounts: accounts.results,
      identities: identities.results,
      journal: journal.results,
    } as unknown as Backup;
  }

  /** 記録だけを控える。accounts か identities を読めないときに使う。 */
  async journal(): Promise<JournalRow[]> {
    return (await this.#db.prepare(JOURNAL).all<JournalRow>()).results;
  }

  /** 復元した後に、アカウント、ログイン先、記録を控えの内容に置き換える。ログイン先のないアカウントの数を返す。 */
  async restore(backup: Backup, newTag: () => string): Promise<number> {
    const ids = JSON.stringify(backup.accounts.map((account) => account.id));
    await this.#db.batch([
      // accounts を全部消すと、外部キーで saves も消える。控えにない人だけを消し、残りは上書きする。
      this.#sql("DELETE FROM accounts WHERE id NOT IN (SELECT value FROM json_each(?1))", ids),
      ...chunks(backup.accounts).map((rows) =>
        this.#sql(
          `INSERT INTO accounts (id, tag, created_at, generation, sync_day, sync_count, suspended)
           SELECT value ->> 'id', '', value ->> 'created_at', value ->> 'generation',
                  value ->> 'sync_day', value ->> 'sync_count', value ->> 'suspended' FROM json_each(?1) WHERE true
           ON CONFLICT (id) DO UPDATE SET created_at = excluded.created_at, generation = excluded.generation,
             sync_day = excluded.sync_day, sync_count = excluded.sync_count,
             suspended = excluded.suspended`,
          rows,
        ),
      ),
      this.#db.prepare("DELETE FROM identities"),
      ...chunks(backup.identities).map((rows) =>
        this.#sql(
          `INSERT INTO identities (provider, subject, account_id, linked_at)
           SELECT value ->> 'provider', value ->> 'subject', value ->> 'account_id', value ->> 'linked_at'
           FROM json_each(?1)`,
          rows,
        ),
      ),
      ...this.#replaceJournal(backup.journal),
    ]);
    return this.#finishRestore(newTag);
  }

  /** accounts か identities を控えられなかったとき。復元した内容に、その後の記録を順にやり直す。 */
  async rebuild(journal: JournalRow[], newTag: () => string): Promise<number> {
    const last = await this.#first<{ seq: number }>(
      "SELECT coalesce(max(seq), 0) AS seq FROM journal",
    );
    const replay = journal
      .filter((row) => row.seq > (last?.seq ?? 0))
      .sort((a, b) => a.seq - b.seq)
      .flatMap(({ kind, account_id: id, provider, subject, at }) => {
        const add = this.#sql(
          "INSERT INTO identities (provider, subject, account_id, linked_at) VALUES (?1, ?2, ?3, ?4)",
          provider,
          subject,
          id,
          at,
        );
        if (kind === "register") {
          const account = `INSERT INTO accounts (id, tag, created_at, generation, sync_day, sync_count)
            VALUES (?1, '', ?2, 0, 0, 0)`;
          return [this.#sql(account, id, at), add];
        }
        if (kind === "link") return [add];
        if (kind === "unlink")
          return [
            this.#sql(
              "DELETE FROM identities WHERE provider = ?1 AND subject = ?2",
              provider,
              subject,
            ),
          ];
        if (kind === "leave") return [this.#sql("DELETE FROM accounts WHERE id = ?1", id)];
        return []; // 街の削除は、最後にまとめて反映する。
      });
    await this.#db.batch([...replay, ...this.#replaceJournal(journal)]);
    return this.#finishRestore(newTag);
  }

  #replaceJournal(journal: JournalRow[]): Statement[] {
    return [
      this.#db.prepare("DELETE FROM journal"),
      ...chunks(journal).map((rows) =>
        this.#sql(
          `INSERT INTO journal (seq, kind, account_id, provider, subject, at)
           SELECT value ->> 'seq', value ->> 'kind', value ->> 'account_id', value ->> 'provider',
                  value ->> 'subject', value ->> 'at' FROM json_each(?1)`,
          rows,
        ),
      ),
    ];
  }

  async #finishRestore(newTag: () => string): Promise<number> {
    const { results } = await this.#db.prepare("SELECT id FROM accounts").all<{ id: string }>();
    await this.#db.batch([
      // 削除と同じ秒に保存した街は、どちらが先か分からない。消したはずの街を戻さない方を選ぶ。
      this.#db.prepare(
        `DELETE FROM saves WHERE account_id IN (SELECT account_id FROM journal WHERE kind = 'delete-save')
         AND saved_at <= (SELECT max(at) FROM journal j
                          WHERE j.kind = 'delete-save' AND j.account_id = saves.account_id)`,
      ),
      // 別々の時点への復元を重ねると、残った街の番号が世代より大きいことがある。次の保存と重ならないようにする。
      this.#db.prepare(
        `UPDATE accounts SET generation = s.latest FROM
           (SELECT account_id, max(generation) AS latest FROM saves GROUP BY account_id) AS s
         WHERE accounts.id = s.account_id AND accounts.generation < s.latest`,
      ),
      this.#db.prepare("DELETE FROM pending"),
      this.#db.prepare("DELETE FROM sessions"),
      ...chunks(results.map(({ id }) => ({ id, tag: newTag() }))).map((rows) =>
        this.#sql(
          `UPDATE accounts SET tag = t.tag FROM
             (SELECT value ->> 'id' AS id, value ->> 'tag' AS tag FROM json_each(?1)) AS t
           WHERE accounts.id = t.id`,
          rows,
        ),
      ),
    ]);
    const row = await this.#first<{ count: number }>(
      `SELECT count(*) AS count FROM accounts
       WHERE NOT EXISTS (SELECT 1 FROM identities WHERE account_id = accounts.id)`,
    );
    return row?.count ?? 0;
  }
}

/** まとめて書く行。1つの値の上限（2MB）に収まるように分ける。 */
function chunks(rows: object[]): string[] {
  const size = 1000;
  return Array.from({ length: Math.ceil(rows.length / size) }, (_, i) =>
    JSON.stringify(rows.slice(i * size, (i + 1) * size)),
  );
}
