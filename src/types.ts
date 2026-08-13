export interface Env {
	OAUTH_KV: KVNamespace;
	IG_CLIENT_ID: string;
	IG_CLIENT_SECRET: string;
	IG_AES_KEY: string;
	BASE_URL: string;
}

export interface IgProps {
	ig_user_id: string;
	ig_username: string;
}

export interface IgToken {
	token: string;
	expires_at: number;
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