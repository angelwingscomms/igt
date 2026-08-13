export interface Env {
	OAUTH_KV: KVNamespace;
	IG_CLIENT_ID: string;
	IG_CLIENT_SECRET: string;
	IG_AES_KEY: string;
	LI_CLIENT_ID: string;
	LI_CLIENT_SECRET: string;
	BASE_URL: string;
}

export interface IgProps {
	ig_user_id: string;
	ig_username: string;
}

export interface LiProps {
	li_user_id: string;
	li_name: string;
}

export interface IgToken {
	token: string;
	expires_at: number;
}

export interface LiToken {
	access: string;
	refresh: string;
	expires_at: number;
	refresh_expires_at: number;
	scopes: string[];
}

export interface LiAccount {
	user_id: string;
	name: string;
	email?: string;
	picture?: string;
	urn: string;
}

export interface IgAccount {
	user_id: string;
	username: string;
	media_count?: number;
	follower_count?: number;
	following_count?: number;
}

export class IgError extends Error {
	constructor(
		message: string,
		public code?: string,
		public subcode?: string,
	) {
		super(message);
	}
}

export class LiError extends Error {}