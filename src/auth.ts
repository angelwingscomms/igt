import { Hono } from "hono";
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./types";
import {
	exchange_code,
	long_token,
	me,
	serve_image,
	store_token,
} from "./ig";

const IG_SCOPE = [
	"instagram_business_basic",
	"instagram_business_content_publish",
	"instagram_business_manage_comments",
].join(",");

interface EnvWithOAuth extends Env {
	OAUTH_PROVIDER: {
		parseAuthRequest(request: Request): Promise<AuthRequest>;
		lookupClient(clientId: string): Promise<{ clientId: string; clientName?: string } | null>;
		completeAuthorization(options: {
			request: AuthRequest;
			userId: string;
			metadata: unknown;
			scope: string[];
			props: unknown;
		}): Promise<{ redirectTo: string }>;
	};
}

const app = new Hono<{ Bindings: EnvWithOAuth }>();

const page = (title: string, body: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0f0f0f; color: #e8e8e8; display: flex; min-height: 100vh; margin: 0; align-items: center; justify-content: center; }
  .card { background: #1a1a1a; border: 1px solid #2c2c2c; border-radius: 12px; padding: 32px; max-width: 460px; width: 90%; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  p { font-size: 14px; line-height: 1.5; color: #b0b0b0; }
  .box { background: #121212; border: 1px solid #2c2c2c; border-radius: 8px; padding: 12px 16px; margin: 12px 0; font-size: 13px; }
  .box b { color: #fff; }
  a.btn, button.btn { display: inline-block; margin-top: 16px; background: #e1306c; color: #fff; border: none; border-radius: 8px; padding: 12px 20px; font-size: 15px; font-weight: 600; text-decoration: none; cursor: pointer; }
  a.ghost, button.ghost { background: #2c2c2c; color: #e8e8e8; }
  code { background: #2c2c2c; padding: 2px 6px; border-radius: 4px; font-size: 12px; }
  .scopes li { margin: 4px 0; }
</style>
</head>
<body><div class="card">${body}</div></body></html>`;

app.get("/", (c) => {
	const env = c.env as Env;
	const configured = !!(env.IG_CLIENT_ID && env.IG_CLIENT_SECRET && env.IG_AES_KEY);
	return c.html(
		page(
			"igt",
			`<h1>igt — instagram agent tools</h1>
			<p>mcp server that posts and manages comments on instagram, for chatgpt, claude, and any mcp client.</p>
			<div class="box"><b>mcp url:</b><br><code>${env.BASE_URL}/mcp</code></div>
			<div class="box"><b>status:</b><br>${configured ? "instagram app configured — ready to connect" : "instagram app not configured yet (missing IG_CLIENT_ID / IG_CLIENT_SECRET / IG_AES_KEY secrets)"}</div>
			<p>connect a client like chatgpt or claude with the mcp url above. the first tool call starts the oauth flow: approve the client, then log in with instagram.</p>
			<p>if you already have an instagram login you want to redo, open <a href="${env.BASE_URL}/authorize" style="color:#e1306c">the authorize page</a> directly.</p>`,
		),
	);
});

app.get("/authorize", async (c) => {
	try {
		const oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
		const clientInfo = await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId);
		if (!clientInfo) {
			return c.text("invalid client_id", 400);
		}
		const key = crypto.randomUUID();
		await c.env.OAUTH_KV.put(`st:${key}`, JSON.stringify(oauthReqInfo), {
			expirationTtl: 600,
		});
		return c.html(
			page(
				"authorize client",
				`<h1>authorize ${clientInfo.clientName ?? "mcp client"}</h1>
				<p>this client wants to act on your instagram account:</p>
				<div class="box"><b>client id:</b> <code>${clientInfo.clientId}</code></div>
				<ul class="scopes">
					<li>post photos and carousels to your feed</li>
					<li>read comments on your posts</li>
					<li>reply to, hide, and delete comments</li>
				</ul>
				<p>you'll be asked to log in with instagram next. the client only gets access while you keep this grant active.</p>
				<form method="POST" action="/authorize">
					<input type="hidden" name="state" value="${key}">
					<button type="button" class="btn ghost" onclick="history.back()">cancel</button>
					<button type="submit" class="btn">continue to instagram login</button>
				</form>`,
			),
		);
	} catch {
		return c.text("invalid oauth request", 400);
	}
});

app.post("/authorize", async (c) => {
	const form = await c.req.formData();
	const key = String(form.get("state") ?? "");
	const raw = await c.env.OAUTH_KV.get(`st:${key}`);
	if (!raw) {
		return c.text("authorization expired — start again", 400);
	}
	const oauthReqInfo: AuthRequest = JSON.parse(raw);
	const clientInfo = await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId);
	if (!clientInfo) {
		return c.text("invalid client_id", 400);
	}
	const u = new URL("https://www.instagram.com/oauth/authorize");
	u.searchParams.set("client_id", c.env.IG_CLIENT_ID);
	u.searchParams.set("redirect_uri", `${c.env.BASE_URL}/callback`);
	u.searchParams.set("response_type", "code");
	u.searchParams.set("scope", IG_SCOPE);
	u.searchParams.set("state", key);
	return c.redirect(u.toString(), 302);
});

app.get("/callback", async (c) => {
	const code = c.req.query("code");
	const state = c.req.query("state");
	if (!code || !state) {
		return c.html(
			page(
				"instagram login failed",
				"<h1>instagram login failed</h1><p>missing code or state. close this tab and try the tool again.</p>",
			),
		);
	}
	const raw = await c.env.OAUTH_KV.get(`st:${state}`);
	if (!raw) {
		return c.html(
			page(
				"instagram login failed",
				"<h1>instagram login failed</h1><p>this login request expired. close this tab and try the tool again.</p>",
			),
		);
	}
	const oauthReqInfo: AuthRequest = JSON.parse(raw);
	try {
		const { short_token, uid } = await exchange_code(c.env, code);
		const t = await long_token(c.env, short_token);
		await store_token(c.env, uid, t);
		let username = "";
		try {
			username = (await me(c.env, t.token)).username;
		} catch {}
		const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
			request: oauthReqInfo,
			userId: uid,
			metadata: { label: `instagram: ${username || uid}` },
			scope: oauthReqInfo.scope,
			props: { ig_user_id: uid, ig_username: username },
		});
		return c.redirect(redirectTo, 302);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return c.html(
			page(
				"instagram login failed",
				`<h1>instagram login failed</h1><p>${msg}</p><p>close this tab and try the tool again.</p>`,
			),
		);
	}
});

app.get("/img/:key", async (c) => {
	const res = await serve_image(c.env, c.req.param("key"));
	if (!res) return c.notFound();
	return res;
});

export { app as AuthHandler };