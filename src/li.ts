import { kv_token_load, kv_token_store, un_b64 } from "./token";
import { LiError } from "./types";
import type { Env, LiAccount, LiToken } from "./types";

export { LiError };

const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const API = "https://api.linkedin.com";
const ACCESS_TTL = 5184000;
const REFRESH_TTL = 157680000;

export async function li_store(env: Env, uid: string, t: LiToken): Promise<void> {
	await kv_token_store(env, `li:${uid}`, t);
}

export async function li_load(env: Env, uid: string): Promise<LiToken | null> {
	return kv_token_load<LiToken>(env, `li:${uid}`);
}

export async function li_has_scope(
	env: Env,
	uid: string,
	scope: string,
): Promise<boolean> {
	const t = await li_load(env, uid);
	return !!t && t.scopes.includes(scope);
}

export async function li_get_raw(env: Env, uid: string): Promise<LiToken> {
	const t = await li_load(env, uid);
	if (!t) throw new LiError("no linkedin account connected");
	return t;
}

export async function li_get(env: Env, uid: string): Promise<LiToken> {
	const t = await li_load(env, uid);
	if (!t) throw new LiError("no linkedin account connected");
	const now = Date.now() / 1000;
	if (t.expires_at - now < 604800 && t.refresh && t.refresh_expires_at > now) {
		try {
			return await li_refresh(env, uid, t);
		} catch {
			// refresh failed; fall back to the stored token
		}
	}
	return t;
}

async function li_refresh(env: Env, uid: string, t: LiToken): Promise<LiToken> {
	const res = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: t.refresh,
			client_id: env.LI_CLIENT_ID,
			client_secret: env.LI_CLIENT_SECRET,
		}),
	});
	const data: any = await res.json();
	if (!res.ok || !data.access_token) {
		throw new LiError(
			`linkedin refresh failed: ${data?.error_description ?? data?.error ?? res.status}`,
		);
	}
	const fresh: LiToken = {
		access: data.access_token,
		refresh: data.refresh_token ?? t.refresh,
		expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? ACCESS_TTL),
		refresh_expires_at:
			Math.floor(Date.now() / 1000) + (data.refresh_token_expires_in ?? REFRESH_TTL),
		scopes: t.scopes,
	};
	await li_store(env, uid, fresh);
	return fresh;
}

export async function li_exchange(env: Env, code: string): Promise<LiToken> {
	const res = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: `${env.BASE_URL}/li/callback`,
			client_id: env.LI_CLIENT_ID,
			client_secret: env.LI_CLIENT_SECRET,
		}),
	});
	const data: any = await res.json();
	if (!res.ok || !data.access_token) {
		throw new LiError(
			`linkedin code exchange failed: ${data?.error_description ?? data?.error ?? res.status}`,
		);
	}
	return {
		access: data.access_token,
		refresh: data.refresh_token ?? "",
		expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? ACCESS_TTL),
		refresh_expires_at:
			Math.floor(Date.now() / 1000) + (data.refresh_token_expires_in ?? REFRESH_TTL),
		scopes: String(data.scope ?? "").split(" ").filter(Boolean),
	};
}

export async function li_me(env: Env, token: string): Promise<LiAccount> {
	const res = await fetch(`${API}/v2/userinfo`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	const data: any = await res.json();
	if (!res.ok || !data.sub) {
		throw new LiError(
			`linkedin userinfo failed: ${data?.message ?? res.status}`,
		);
	}
	return {
		user_id: String(data.sub),
		name: data.name ?? "",
		email: data.email,
		picture: data.picture,
		urn: `urn:li:person:${data.sub}`,
	};
}

export async function li_api(
	env: Env,
	uid: string,
	path: string,
	opts: {
		method?: string;
		body?: unknown;
		version?: string;
	} = {},
): Promise<any> {
	const token = await li_get(env, uid);
	const headers: Record<string, string> = {
		Authorization: `Bearer ${token.access}`,
		"X-Restli-Protocol-Version": "2.0.0",
	};
	if (opts.body !== undefined) headers["Content-Type"] = "application/json";
	if (opts.version) headers["Linkedin-Version"] = opts.version;
	const res = await fetch(`${API}${path}`, {
		method: opts.method ?? "GET",
		headers,
		body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
	});
	const text = await res.text();
	let data: any = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = text;
	}
	if (!res.ok) {
		throw new LiError(
			typeof data === "string"
				? `linkedin api ${res.status}: ${data.slice(0, 200)}`
				: `linkedin api ${res.status}: ${
						data?.message ?? data?.serviceErrorCode ?? res.statusText
				  }`,
		);
	}
	return data;
}

export async function li_upload_image(
	env: Env,
	uid: string,
	image: string,
	mime: string,
): Promise<string> {
	let bytes: Uint8Array;
	let mt = mime;
	if (/^https?:\/\//i.test(image)) {
		const img = await fetch(image);
		if (!img.ok) throw new LiError(`image fetch failed: ${img.status}`);
		bytes = new Uint8Array(await img.arrayBuffer());
		mt = img.headers.get("content-type") ?? mt;
	} else {
		let b64 = image;
		if (b64.startsWith("data:")) {
			const m = b64.match(/^data:([^;]+);base64,(.+)$/s);
			if (m) {
				mt = m[1];
				b64 = m[2];
			} else {
				b64 = b64.slice(b64.indexOf(",") + 1);
			}
		}
		bytes = un_b64(b64.replace(/\s/g, ""));
	}
	if (bytes.byteLength > 8 * 1024 * 1024) {
		throw new LiError("image larger than 8mb");
	}
	const me = await li_api(env, uid, `/v2/userinfo`, { version: "202507" });
	const reg = await li_api(env, uid, `/v2/assets?action=registerUpload`, {
		method: "POST",
		body: {
			registerUploadRequest: {
				owner: `urn:li:person:${me.sub}`,
				recipes: ["urn:li:digitalmediaRecipe:feedshare-image"],
				serviceRelationships: [
					{
						relationshipType: "OWNER",
						identifier: "urn:li:userGeneratedContent",
					},
				],
				supportedUploadMechanism: ["SYNCHRONOUS_UPLOAD"],
			},
		},
		version: "202507",
	});
	const upload =
		reg?.value?.uploadMechanism?.["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"];
	if (!upload?.uploadUrl) {
		throw new LiError("linkedin registerUpload missing uploadUrl");
	}
	const buf = new Uint8Array(bytes.byteLength);
	buf.set(bytes);
	const up = await fetch(upload.uploadUrl, {
		method: "PUT",
		headers: {
			Authorization: `Bearer ${(await li_get(env, uid)).access}`,
			"Content-Type": mt,
		},
		body: new Blob([buf]),
	});
	if (!up.ok) throw new LiError(`linkedin upload failed: ${up.status}`);
	return reg.value.asset;
}
export async function li_post_urn(env: Env, uid: string, share_urn: string): Promise<string> {
	const m = share_urn.match(/urn:li:(share|ugcPost|activity):(\d+)/);
	if (m) return `urn:li:${m[1]}:${m[2]}`;
	return share_urn;
}