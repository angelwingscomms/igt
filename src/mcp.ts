import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getMcpAuthContext } from "agents/mcp/server";
import type { Env } from "./types";
import { LiError, li_api, li_get_raw, li_has_scope, li_me, li_upload_image } from "./li";
import { IgError, get_account, ig_api, store_image } from "./ig";

export const env_storage = new AsyncLocalStorage<Env>();

export function get_env(): Env {
	const env = env_storage.getStore();
	if (!env) throw new Error("env not available");
	return env;
}

function ctx_ig(): { env: Env; uid: string } {
	const auth = getMcpAuthContext();
	const uid = auth?.props?.ig_user_id as string | undefined;
	if (!uid) throw new Error("no instagram account connected");
	return { env: get_env(), uid };
}

function ctx_li(): { env: Env; uid: string } {
	const auth = getMcpAuthContext();
	const uid = auth?.props?.li_user_id as string | undefined;
	if (!uid) throw new Error("no linkedin account connected");
	return { env: get_env(), uid };
}

function ok(text: string) {
	return { content: [{ type: "text" as const, text }] };
}

function err(e: unknown) {
	const msg =
		e instanceof IgError
			? `instagram api error: ${e.message}${e.code ? ` (${e.code})` : ""}`
			: e instanceof LiError
				? `linkedin api error: ${e.message}`
				: e instanceof Error
					? e.message
					: String(e);
	return ok(msg);
}

export function create_server() {
	const server = new McpServer({
		name: "igt - instagram agent tools",
		version: "1.0.0",
	});

	server.registerTool(
		"ig_account",
		{
			description:
				"get the connected instagram account: username, id, follower count, media count, and posts remaining in the 24h quota",
		},
		async () => {
			const c = ctx_ig();
			try {
				const acc = await get_account(c.env, c.uid);
				const quota = await ig_api(c.env, c.uid, `/${c.uid}/content_publishing_limit`, {
					params: { fields: "quota_usage,config" },
				});
				const q = quota?.data?.[0];
				return ok(
					JSON.stringify(
						{
							username: acc.username,
							user_id: acc.user_id,
							follower_count: acc.follower_count,
							following_count: acc.following_count,
							media_count: acc.media_count,
							posts_remaining: q?.config?.quota_total !== undefined
								? Math.max(0, q.config.quota_total - (q.quota_usage ?? 0))
								: undefined,
						},
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_media",
		{
			description:
				"list the connected account's recent posts: id, caption, type, permalink, like and comment counts",
			inputSchema: { limit: z.number().int().min(1).max(50).default(20) },
		},
		async ({ limit }) => {
			const c = ctx_ig();
			try {
				const data = await ig_api(c.env, c.uid, `/${c.uid}/media`, {
					params: {
						fields:
							"id,caption,media_type,permalink,thumbnail_url,timestamp,like_count,comments_count",
						limit: String(limit),
					},
				});
				return ok(JSON.stringify(data?.data ?? [], null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_comments",
		{
			description:
				"list top-level comments on a post: id, username, text, timestamp, like count. replies are separate",
			inputSchema: {
				media_id: z.string(),
				limit: z.number().int().min(1).max(50).default(50),
			},
		},
		async ({ media_id, limit }) => {
			const c = ctx_ig();
			try {
				const data = await ig_api(c.env, c.uid, `/${media_id}/comments`, {
					params: {
						fields: "id,text,timestamp,like_count,from{id,username}",
						limit: String(limit),
					},
				});
				return ok(JSON.stringify(data?.data ?? [], null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_comment_replies",
		{
			description: "list replies to a comment",
			inputSchema: {
				comment_id: z.string(),
				limit: z.number().int().min(1).max(50).default(50),
			},
		},
		async ({ comment_id, limit }) => {
			const c = ctx_ig();
			try {
				const data = await ig_api(c.env, c.uid, `/${comment_id}/replies`, {
					params: {
						fields: "id,text,timestamp,like_count,from{id,username}",
						limit: String(limit),
					},
				});
				return ok(JSON.stringify(data?.data ?? [], null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_post_photo",
		{
			description:
				"publish a photo to the instagram feed. pass image (base64 data) or image_url (a public url). optional caption and alt_text. returns the published media id and permalink",
			inputSchema: {
				image: z
					.string()
					.optional()
					.describe("base64 image data, optionally a data:image/...;base64,... url"),
				image_url: z.string().optional().describe("public https url of the image"),
				mime: z.string().optional().describe("image mime type, e.g. image/jpeg"),
				caption: z.string().optional(),
				alt_text: z.string().optional(),
			},
		},
		async (args: { image?: string; image_url?: string; mime?: string; caption?: string; alt_text?: string }) => {
			const c = ctx_ig();
			try {
				const src = args.image_url ?? args.image;
				if (!src) return ok("provide either image or image_url");
				const url = await store_image(c.env, src, args.mime ?? "image/jpeg");
				const params: Record<string, string> = { image_url: url };
				if (args.caption) params.caption = args.caption;
				if (args.alt_text) params.alt_text = args.alt_text;
				const container = await ig_api(c.env, c.uid, `/${c.uid}/media`, {
					method: "POST",
					params,
				});
				const published = await ig_api(c.env, c.uid, `/${c.uid}/media_publish`, {
					method: "POST",
					params: { creation_id: container.id },
				});
				return ok(
					JSON.stringify(
						{ media_id: published.id, permalink: `https://instagram.com/p/${published.id}` },
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_post_carousel",
		{
			description:
				"publish a carousel post (up to 10 images). each item takes image (base64) or image_url. returns the published media id and permalink",
			inputSchema: {
				items: z
					.array(
						z.object({
							image: z.string().optional(),
							image_url: z.string().optional(),
							mime: z.string().optional(),
						}),
					)
					.min(2)
					.max(10),
				caption: z.string().optional(),
				alt_text: z.string().optional(),
			},
		},
		async (args: {
			items: { image?: string; image_url?: string; mime?: string }[];
			caption?: string;
			alt_text?: string;
		}) => {
			const c = ctx_ig();
			try {
				const children: string[] = [];
				for (const item of args.items) {
					const src = item.image_url ?? item.image;
					if (!src) return ok("each carousel item needs image or image_url");
					const url = await store_image(c.env, src, item.mime ?? "image/jpeg");
					const child = await ig_api(c.env, c.uid, `/${c.uid}/media`, {
						method: "POST",
						params: {
							image_url: url,
							is_carousel_item: "true",
							...(args.alt_text ? { alt_text: args.alt_text } : {}),
						},
					});
					children.push(child.id);
				}
				const params: Record<string, string> = {
					media_type: "CAROUSEL",
					children: children.join(","),
				};
				if (args.caption) params.caption = args.caption;
				const container = await ig_api(c.env, c.uid, `/${c.uid}/media`, {
					method: "POST",
					params,
				});
				const published = await ig_api(c.env, c.uid, `/${c.uid}/media_publish`, {
					method: "POST",
					params: { creation_id: container.id },
				});
				return ok(
					JSON.stringify(
						{ media_id: published.id, permalink: `https://instagram.com/p/${published.id}` },
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_reply",
		{
			description: "reply to a comment on a post",
			inputSchema: {
				comment_id: z.string(),
				message: z.string().max(1000),
			},
		},
		async (args: { comment_id: string; message: string }) => {
			const c = ctx_ig();
			try {
				const data = await ig_api(c.env, c.uid, `/${args.comment_id}/replies`, {
					method: "POST",
					params: { message: args.message },
				});
				return ok(JSON.stringify({ reply_id: data.id }, null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_comment",
		{
			description: "post a top-level comment on a media post",
			inputSchema: {
				media_id: z.string(),
				message: z.string().max(1000),
			},
		},
		async (args: { media_id: string; message: string }) => {
			const c = ctx_ig();
			try {
				const data = await ig_api(c.env, c.uid, `/${args.media_id}/comments`, {
					method: "POST",
					params: { message: args.message },
				});
				return ok(JSON.stringify({ comment_id: data.id }, null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"ig_delete_comment",
		{
			description: "delete a comment on the account's media",
			inputSchema: { comment_id: z.string() },
		},
		async (args: { comment_id: string }) => {
			const c = ctx_ig();
			try {
				await ig_api(c.env, c.uid, `/${args.comment_id}`, { method: "DELETE" });
				return ok("deleted");
			} catch (e) {
				return err(e);
			}
		},
	);

	for (const hide of [true, false]) {
		server.registerTool(
			hide ? "ig_hide_comment" : "ig_show_comment",
			{
				description: hide
					? "hide a comment from the account's media"
					: "unhide a previously hidden comment",
				inputSchema: { comment_id: z.string() },
			},
			async (args: { comment_id: string }) => {
				const c = ctx_ig();
				try {
					await ig_api(c.env, c.uid, `/${args.comment_id}`, {
						method: "POST",
						params: { hide: String(hide) },
					});
					return ok("ok");
				} catch (e) {
					return err(e);
				}
			},
		);
	}

	server.registerTool(
		"ig_container_status",
		{
			description:
				"check whether a media container finished processing (finished/expired/error/in_progress)",
			inputSchema: { container_id: z.string() },
		},
		async (args: { container_id: string }) => {
			const c = ctx_ig();
			try {
				const data = await ig_api(c.env, c.uid, `/${args.container_id}`, {
					params: { fields: "status_code,status" },
				});
				return ok(JSON.stringify(data, null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	const LI_VER = "202507";

	async function li_perm_gate(
		c: { env: Env; uid: string },
		scope: string,
		what: string,
	): Promise<string | null> {
		const t = await li_has_scope(c.env, c.uid, scope);
		if (!t) {
			return `linkedin ${what} need the restricted "${scope}" permission, which this app does not have yet. post on linkedin works without it.`;
		}
		return null;
	}

	server.registerTool(
		"li_account",
		{
			description:
				"get the connected linkedin account: name, email, profile picture url, and which tools the grant can use",
		},
		async () => {
			const c = ctx_li();
			try {
				const t = await li_get_raw(c.env, c.uid);
				const acc = await li_me(c.env, t.access);
				const comments_ok = t.scopes.includes("w_member_social_feed");
				return ok(
					JSON.stringify(
						{
							name: acc.name,
							user_id: acc.user_id,
							email: acc.email,
							picture: acc.picture,
							urn: acc.urn,
							can_post: t.scopes.includes("w_member_social"),
							can_manage_comments: comments_ok,
						},
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"li_post",
		{
			description:
				"publish a text post to the connected linkedin profile. returns the ugcPost id and urn",
			inputSchema: {
				text: z.string().max(3000),
				visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
			},
		},
		async (args: { text: string; visibility: string }) => {
			const c = ctx_li();
			try {
				const me = await li_api(c.env, c.uid, `/v2/userinfo`, {
					version: LI_VER,
				});
				const res = await li_api(c.env, c.uid, `/v2/ugcPosts`, {
					method: "POST",
					version: LI_VER,
					body: {
						author: `urn:li:person:${me.sub}`,
						lifecycleState: "PUBLISHED",
						specificContent: {
							"com.linkedin.ugc.ShareContent": {
								shareCommentary: { text: args.text },
								shareMediaCategory: "NONE",
							},
						},
						visibility: {
							"com.linkedin.ugc.MemberNetworkVisibility": args.visibility,
						},
					},
				});
				const id = res?.id ?? "";
				return ok(
					JSON.stringify(
						{
							ugc_post_id: id,
							urn: id ? `urn:li:ugcPost:${id}` : "",
							url: id ? `https://www.linkedin.com/feed/update/urn:li:ugcPost:${id}` : "",
						},
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"li_post_image",
		{
			description:
				"publish a post with one image to the linkedin profile. pass image (base64) or image_url (public url). returns the ugcPost id and urn",
			inputSchema: {
				image: z.string().optional().describe("base64 image data, optionally a data:image/...;base64,... url"),
				image_url: z.string().optional().describe("public https url of the image"),
				mime: z.string().optional().describe("image mime type, e.g. image/jpeg"),
				text: z.string().max(3000).optional(),
				visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
			},
		},
		async (args: {
			image?: string;
			image_url?: string;
			mime?: string;
			text?: string;
			visibility: string;
		}) => {
			const c = ctx_li();
			try {
				const src = args.image_url ?? args.image;
				if (!src) return ok("provide either image or image_url");
				const asset = await li_upload_image(
					c.env,
					c.uid,
					src,
					args.mime ?? "image/jpeg",
				);
				const me = await li_api(c.env, c.uid, `/v2/userinfo`, {
					version: LI_VER,
				});
				const res = await li_api(c.env, c.uid, `/v2/ugcPosts`, {
					method: "POST",
					version: LI_VER,
					body: {
						author: `urn:li:person:${me.sub}`,
						lifecycleState: "PUBLISHED",
						specificContent: {
							"com.linkedin.ugc.ShareContent": {
								shareCommentary: { text: args.text ?? "" },
								shareMediaCategory: "IMAGE",
								media: [
									{
										status: "READY",
										description: { text: args.text ?? "" },
										media: asset,
									},
								],
							},
						},
						visibility: {
							"com.linkedin.ugc.MemberNetworkVisibility": args.visibility,
						},
					},
				});
				const id = res?.id ?? "";
				return ok(
					JSON.stringify(
						{
							ugc_post_id: id,
							urn: id ? `urn:li:ugcPost:${id}` : "",
							url: id ? `https://www.linkedin.com/feed/update/urn:li:ugcPost:${id}` : "",
						},
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"li_comments",
		{
			description:
				"list comments on a linkedin post. pass the share/ugcPost urn (or just the numeric id). comments on linkedin need the restricted w_member_social_feed permission",
			inputSchema: {
				post_urn: z.string().describe("urn like urn:li:ugcPost:123 or urn:li:share:123"),
				limit: z.number().int().min(1).max(200).default(20),
			},
		},
		async (args: { post_urn: string; limit: number }) => {
			const c = ctx_li();
			try {
				const gate = await li_perm_gate(c, "w_member_social_feed", "comments");
				if (gate) return ok(gate);
				const data = await li_api(
					c.env,
					c.uid,
					`/rest/socialActions/${encodeURIComponent(args.post_urn)}/comments?count=${args.limit}`,
					{ version: LI_VER },
				);
				const items = (data?.elements ?? []).map((e: any) => ({
					urn: e.comment,
					author: e.actor,
					message: e.message?.text ?? "",
					created: e.created?.time,
				}));
				return ok(JSON.stringify(items, null, 2));
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"li_comment",
		{
			description:
				"comment on a linkedin post. pass the post urn (or numeric id). needs the restricted w_member_social_feed permission",
			inputSchema: {
				post_urn: z.string().describe("urn like urn:li:ugcPost:123 or urn:li:share:123"),
				message: z.string().max(3000),
			},
		},
		async (args: { post_urn: string; message: string }) => {
			const c = ctx_li();
			try {
				const gate = await li_perm_gate(c, "w_member_social_feed", "comments");
				if (gate) return ok(gate);
				const urn = args.post_urn.includes(":")
					? args.post_urn
					: `urn:li:ugcPost:${args.post_urn}`;
				const me = await li_api(c.env, c.uid, `/v2/userinfo`, {
					version: LI_VER,
				});
				const data = await li_api(
					c.env,
					c.uid,
					`/rest/socialActions/${encodeURIComponent(urn)}/comments`,
					{
						method: "POST",
						version: LI_VER,
						body: {
							actor: `urn:li:person:${me.sub}`,
							object: urn,
							message: { text: args.message },
						},
					},
				);
				return ok(
					JSON.stringify(
						{
							comment_urn: data?.comment ?? "",
							id: data?.id ?? "",
						},
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"li_reply",
		{
			description:
				"reply to a linkedin comment. comment_urn is the composite urn like urn:li:comment:(urn:li:activity:123,456). needs the restricted w_member_social_feed permission",
			inputSchema: {
				comment_urn: z.string(),
				post_urn: z.string().describe("urn of the post the comment is on"),
				message: z.string().max(3000),
			},
		},
		async (args: { comment_urn: string; post_urn: string; message: string }) => {
			const c = ctx_li();
			try {
				const gate = await li_perm_gate(c, "w_member_social_feed", "comments");
				if (gate) return ok(gate);
				const me = await li_api(c.env, c.uid, `/v2/userinfo`, {
					version: LI_VER,
				});
				const data = await li_api(
					c.env,
					c.uid,
					`/rest/socialActions/${encodeURIComponent(args.comment_urn)}/comments`,
					{
						method: "POST",
						version: LI_VER,
						body: {
							actor: `urn:li:person:${me.sub}`,
							object: args.post_urn,
							message: { text: args.message },
							parentComment: args.comment_urn,
						},
					},
				);
				return ok(
					JSON.stringify(
						{
							comment_urn: data?.comment ?? "",
							id: data?.id ?? "",
						},
						null,
						2,
					),
				);
			} catch (e) {
				return err(e);
			}
		},
	);

	server.registerTool(
		"li_delete_comment",
		{
			description:
				"delete a linkedin comment. pass the composite comment urn. needs the restricted w_member_social_feed permission",
			inputSchema: { comment_urn: z.string() },
		},
		async (args: { comment_urn: string }) => {
			const c = ctx_li();
			try {
				const gate = await li_perm_gate(c, "w_member_social_feed", "comments");
				if (gate) return ok(gate);
				await li_api(c.env, c.uid, `/rest/socialActions/${encodeURIComponent(args.comment_urn)}`, {
					method: "DELETE",
					version: LI_VER,
				});
				return ok("deleted");
			} catch (e) {
				return err(e);
			}
		},
	);

	return server;
}