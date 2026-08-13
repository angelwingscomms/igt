import type { Env } from "./types";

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

export async function kv_token_store(
	env: Env,
	key: string,
	value: unknown,
): Promise<void> {
	const k = await derive_key(env);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const enc = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv },
			k,
			new TextEncoder().encode(JSON.stringify(value)),
		),
	);
	const blob = new Uint8Array(iv.length + enc.length);
	blob.set(iv);
	blob.set(enc, iv.length);
	await env.OAUTH_KV.put(key, b64(blob));
}

export async function kv_token_load<T>(env: Env, key: string): Promise<T | null> {
	const raw = await env.OAUTH_KV.get(key);
	if (!raw) return null;
	try {
		const k = await derive_key(env);
		const blob = un_b64(raw);
		const iv = blob.slice(0, 12);
		const data = blob.slice(12);
		const dec = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, k, data);
		return JSON.parse(new TextDecoder().decode(dec)) as T;
	} catch {
		return null;
	}
}

export function b64(bytes: Uint8Array): string {
	let s = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(s);
}

export function un_b64(s: string): Uint8Array {
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		out[i] = bin.charCodeAt(i);
	}
	return out;
}