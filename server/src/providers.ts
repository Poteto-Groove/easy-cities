/**
 * ログインに使う3つのサービスの違い（仕様 docs/tasks/14-cloud-save.md の3章）。
 *
 * どれも OAuth の認可コードと PKCE（S256）を使う。受け取るのは利用者 ID だけで、
 * アクセストークンは ID を確かめたら捨てる。通信は引数の fetch で行う。
 */
import type { Provider } from "./store.ts";

export interface Client {
  id: string;
  secret: string;
}

export interface Challenge {
  state: string;
  verifier: string;
  nonce: string;
}

interface Service {
  authorize: string;
  token: string;
  /** 認証先が自分の名前を戻り先に付ける場合の値（RFC 9207）。 */
  issuer?: string;
  /** 認証画面へ送る、共通の値のほかに要るもの。 */
  params(challenge: Challenge): Record<string, string>;
  subject(token: Record<string, unknown>, context: Context): Promise<unknown>;
}

interface Context {
  client: Client;
  nonce: string;
  now: number;
  fetch: typeof fetch;
}

const TIMEOUT_MS = 10_000;

export const SERVICES: Record<Provider, Service> = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    // 公式の説明では profile か email も添える。openid だけで通るかを、実装のCで最初に試す。
    params: ({ nonce }) => ({ scope: "openid", nonce }),
    async subject(token, { client, nonce, now }) {
      const claims = payload(token.id_token);
      const issued =
        (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com") &&
        claims.aud === client.id &&
        typeof claims.exp === "number" &&
        claims.exp > now &&
        claims.nonce === nonce;
      if (!issued) throw new LoginError("id-token");
      return claims.sub;
    },
  },
  discord: {
    authorize: "https://discord.com/oauth2/authorize",
    token: "https://discord.com/api/v10/oauth2/token",
    issuer: "https://discord.com",
    params: () => ({ scope: "identify" }),
    subject: async (token, context) =>
      (await getJson(context, "https://discord.com/api/v10/users/@me", token.access_token)).id,
  },
  github: {
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    params: () => ({}),
    async subject(token, context) {
      const { id } = await getJson(context, "https://api.github.com/user", token.access_token);
      return Number.isSafeInteger(id) ? String(id) : undefined;
    },
  },
};

/** 記録に残してよい、短い理由だけを持つ。サービスからの応答や URL は入れない。 */
export class LoginError extends Error {
  override name = "LoginError";
}

export function authorizeUrl(
  provider: Provider,
  clientId: string,
  redirectUri: string,
  challenge: Challenge,
  codeChallenge: string,
): string {
  const service = SERVICES[provider];
  const url = new URL(service.authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state: challenge.state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    ...service.params(challenge),
  }).toString();
  return url.href;
}

/** 認可コードを利用者 ID に換える。 */
export async function identify(
  provider: Provider,
  login: { code: string; verifier: string; redirectUri: string },
  context: Context,
): Promise<string> {
  const service = SERVICES[provider];
  const token = await requestJson(context, service.token, {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: login.code,
      redirect_uri: login.redirectUri,
      client_id: context.client.id,
      client_secret: context.client.secret,
      code_verifier: login.verifier,
    }),
  });
  // GitHub は失敗しても 200 を返し、error に理由を入れる。
  if ("error" in token) throw new LoginError("token");
  const subject = await service.subject(token, context);
  if (typeof subject !== "string" || !/^[\x21-\x7e]{1,255}$/.test(subject))
    throw new LoginError("subject");
  return subject;
}

function getJson(context: Context, url: string, token: unknown): Promise<Record<string, unknown>> {
  if (typeof token !== "string") throw new LoginError("token");
  // GitHub の API は User-Agent のない要求を断る。
  return requestJson(context, url, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "easy-cities",
    },
  });
}

async function requestJson(
  context: Context,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    // 認可コードと秘密鍵を、別の場所へ転送させない。
    const response = await context.fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new LoginError(`status-${response.status}`);
    body = await response.json();
  } catch (error) {
    throw error instanceof LoginError ? error : new LoginError("network");
  }
  if (!isRecord(body)) throw new LoginError("response");
  return body;
}

/** ID トークンの中身。Google の窓口から TLS で直接受け取るため、署名の検証は省ける（仕様3章）。 */
function payload(token: unknown): Record<string, unknown> {
  try {
    const part = typeof token === "string" ? token.split(".")[1] : "";
    const text = atob(part.replaceAll("-", "+").replaceAll("_", "/"));
    const claims: unknown = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(text, (c) => c.charCodeAt(0))),
    );
    if (isRecord(claims)) return claims;
  } catch {
    // 下で断る。
  }
  throw new LoginError("id-token");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
