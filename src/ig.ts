import { IgError } from "./types";
import type { Env, IgAccount, IgToken } from "./types";

export { IgError };

const API = "https://graph.instagram.com/v26.0";
const TOKEN_TTL = 5184000;

async function derive_key(env: Env): Promise<CryptoKey> {
	const hex = env.IG_AES_KEY.replace(/-/g, "").padEnd(64, "0").slice(0, 64);
	const raw = new Uint8Array(32);
	for (let i = 0; i < 32; i++) {
		raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
		"encrypt",
		"decrypt",
	]);
}

export async function store_token(env: Env, uid: string, t: IgToken): Promise<void> {
	const key = await derive_key(env);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const enc = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv },
			key,
			new TextEncoder().encode(JSON.stringify(t)),
		),
	);
	const blob = new Uint8Array(iv.length + enc.length);
	blob.set(iv);
	blob.set(enc, iv.length);
	await env.OAUTH_KV.put(`ig:${uid}`, base64(blob));
}

export async function load_token(env: Env, uid: string): Promise<IgToken | null> {
	const raw = await env.OAUTH_KV.get(`ig:${uid}`);
	if (!raw) return null;
	try {
		const key = await derive_key(env);
		const blob = unbase64(raw);
		const iv = blob.slice(0, 12);
		const data = blob.slice(12);
		const dec = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv },
			key,
			data,
		);
		return JSON.parse(new TextDecoder().decode(dec));
	} catch {
		return null;
	}
}

export async function get_token(env: Env, uid: string): Promise<IgToken> {
	const t = await load_token(env, uid);
	if (!t) {
		throw new IgErrorLocal("no instagram account connected");
	}
	const now = Date.now() / 1000;
	const age = now - (t.expires_at - TOKEN_TTL);
	if (t.expires_at - now < 604800 && age > 86400) {
		try {
			return await refresh_token(env, uid, t);
		} catch {
			// refresh failed; fall back to the stored token
		}
	}
	return t;
}

async function refresh_token(env: Env, uid: string, t: IgToken): Promise<IgToken> {
	const u = new URL(`${API}/refresh_access_token`);
	u.searchParams.set("grant_type", "ig_refresh_token");
	u.searchParams.set("access_token", t.token);
	const res = await fetch(u.toString());
	const data: any = await res.json();
	if (!res.ok || !data.access_token) {
		throw new IgErrorLocal(`refresh failed: ${data?.error?.message ?? res.status}`);
	}
	const fresh: IgToken = {
		token: data.access_token,
		expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? TOKEN_TTL),
	};
	await store_token(env, uid, fresh);
	return fresh;
}

class IgErrorLocal extends Error {}

export async function ig_api(
	env: Env,
	uid: string,
	path: string,
	opts: { method?: string; params?: Record<string, string> } = {},
): Promise<any> {
	const token = await get_token(env, uid);
	const u = new URL(`${API}${path}`);
	for (const [k, v] of Object.entries(opts.params ?? {})) {
		u.searchParams.set(k, v);
	}
	u.searchParams.set("access_token", token.token);
	const res = await fetch(u.toString(), {
		method: opts.method ?? "GET",
	});
	const data: any = await res.json();
	if (!res.ok || data.error) {
		const e = data.error ?? {};
		throw new IgError(
			e.message ?? `instagram api ${res.status}`,
			e.type,
			e.error_subcode,
		);
	}
	return data;
}

export async function get_account(env: Env, uid: string): Promise<IgAccount> {
	const data = await ig_api(env, uid, `/me`, {
		params: {
			fields: "username,user_id,media_count,follower_count,following_count",
		},
	});
	return {
		user_id: String(data.user_id ?? uid),
		username: data.username ?? "",
		media_count: data.media_count,
		follower_count: data.follower_count,
		following_count: data.following_count,
	};
}

export async function exchange_code(env: Env, code: string): Promise<{
	short_token: string;
	uid: string;
}> {
	const res = await fetch("https://api.instagram.com/oauth/access_token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: env.IG_CLIENT_ID,
			client_secret: env.IG_CLIENT_SECRET,
			grant_type: "authorization_code",
			redirect_uri: `${env.BASE_URL}/callback`,
			code,
		}),
	});
	const data: any = await res.json();
	if (!res.ok || !data.access_token) {
		throw new IgErrorLocal(
			`instagram code exchange failed: ${data?.error_message ?? data?.error ?? res.status}`,
		);
	}
	return { short_token: data.access_token, uid: String(data.user_id) };
}

export async function long_token(env: Env, short: string): Promise<IgToken> {
	const u = new URL(`${API}/access_token`);
	u.searchParams.set("grant_type", "ig_exchange_token");
	u.searchParams.set("client_secret", env.IG_CLIENT_SECRET);
	u.searchParams.set("access_token", short);
	const res = await fetch(u.toString());
	const data: any = await res.json();
	if (!res.ok || !data.access_token) {
		throw new IgErrorLocal(
			`long-lived exchange failed: ${data?.error?.message ?? res.status}`,
		);
	}
	return {
		token: data.access_token,
		expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? TOKEN_TTL),
	};
}

export async function me(env: Env, token: string): Promise<{ uid: string; username: string }> {
	const u = new URL(`${API}/me`);
	u.searchParams.set("fields", "username,user_id");
	u.searchParams.set("access_token", token);
	const res = await fetch(u.toString());
	const data: any = await res.json();
	if (!res.ok || !data.user_id) {
		throw new IgErrorLocal(
			`me failed: ${data?.error?.message ?? res.status}`,
		);
	}
	return { uid: String(data.user_id), username: data.username ?? "" };
}

export async function store_image(
	env: Env,
	image: string,
	mime: string,
): Promise<string> {
	if (/^https?:\/\//i.test(image)) return image;
	let b64 = image;
	if (b64.startsWith("data:")) {
		const m = b64.match(/^data:([^;]+);base64,(.+)$/s);
		if (m) {
			mime = m[1];
			b64 = m[2];
		} else {
			b64 = b64.slice(b64.indexOf(",") + 1);
		}
	}
	const bytes = unbase64(b64.replace(/\s/g, ""));
	if (bytes.byteLength > 8 * 1024 * 1024) {
		throw new IgErrorLocal("image larger than 8mb");
	}
	const key = crypto.randomUUID();
	await env.OAUTH_KV.put(`img:${key}`, bytes, {
		expirationTtl: 172800,
		metadata: { mime: mime || "image/jpeg" },
	});
	return `${env.BASE_URL}/img/${key}`;
}

export async function serve_image(
	env: Env,
	key: string,
): Promise<Response | null> {
	const v = await env.OAUTH_KV.getWithMetadata(`img:${key}`, "arrayBuffer");
	if (v.value === null) return null;
	const mime: any = (v.metadata as any)?.mime ?? "image/jpeg";
	return new Response(v.value, {
		headers: {
			"Content-Type": mime,
			"Cache-Control": "public, max-age=86400",
		},
	});
}

function base64(bytes: Uint8Array): string {
	let s = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(s);
}

function unbase64(s: string): Uint8Array {
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		out[i] = bin.charCodeAt(i);
	}
	return out;
}