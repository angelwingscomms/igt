# igt

Instagram MCP server for ChatGPT, Claude, and any MCP client.

Post photos and carousels, reply to comments, moderate comments — through
natural language, over OAuth.

Live at https://igt.apexlinks.workers.dev/mcp

## How it works

Two OAuth layers, like the GitHub connector pattern:

1. The MCP client (ChatGPT, Claude) authenticates against this server using
   OAuth 2.1. The server implements the full protocol with
   `@cloudflare/workers-oauth-provider`: dynamic client registration
   (`/oauth/register`), PKCE S256, refresh tokens, discovery documents.
2. You connect your Instagram account through Business Login for Instagram.
   The Instagram token is encrypted at rest and never leaves the server.

Tools:

| Tool | What it does |
| --- | --- |
| `ig_account` | Account info, follower count, 24h post quota remaining |
| `ig_media` | List recent posts |
| `ig_comments` | List comments on a post |
| `ig_comment_replies` | List replies to a comment |
| `ig_post_photo` | Publish a photo (base64 or public URL) with caption |
| `ig_post_carousel` | Publish a carousel of up to 10 images |
| `ig_reply` | Reply to a comment |
| `ig_comment` | Comment on a post |
| `ig_delete_comment` | Delete a comment |
| `ig_hide_comment` / `ig_show_comment` | Hide or show a comment |
| `ig_container_status` | Check a media container's publishing status |

## Setup

### 1. Meta app

1. Go to https://developers.facebook.com and create an app (type: Business).
2. Add the Instagram product, then choose "API setup with Instagram login".
3. Create the Instagram app ID and secret in Business login settings.
4. In Business login settings, add the redirect URI:
   `https://igt.apexlinks.workers.dev/callback`
5. Add your Instagram professional account as a tester or admin in the app
   roles. Tester status is enough for your own account; no app review needed.
6. The account you connect must be a professional (business or creator)
   account.

### 2. Secrets

```bash
wrangler secret put IG_CLIENT_SECRET
wrangler secret put IG_AES_KEY        # 32 random bytes as 64 hex chars
wrangler secret put IG_CLIENT_ID
```

`IG_AES_KEY` encrypts the Instagram tokens at rest in KV.

### 3. Deploy

```bash
pnpm install
wrangler deploy
```

The server is ready when `/.well-known/oauth-authorization-server` returns
the discovery document.

## Connecting clients

Connect any client that supports remote MCP with OAuth to
`https://igt.apexlinks.workers.dev/mcp`.

- ChatGPT: add a custom MCP server with that URL.
- Claude.ai: add a custom connector with that URL.
- Claude Code: `claude mcp add igt --transport http https://igt.apexlinks.workers.dev/mcp`
- MCP Inspector, Cursor, and others that speak OAuth also work.

On the first tool call the client opens the OAuth flow in your browser:
approve the client, log in with Instagram, and the grant is created. Tokens
refresh automatically (Instagram long-lived tokens last 60 days and refresh
for another 60 when they near expiry).

## Notes and limits

- Posts count against Instagram's API limit: 100 per rolling 24 hours.
- Image uploads go through this server (base64 images are served from KV for
  48 hours while Instagram fetches them) or directly via a public `image_url`.
- The Instagram token is scoped to the permissions requested at login:
  `instagram_business_basic`, `instagram_business_content_publish`,
  `instagram_business_manage_comments`.
- Deleting a comment works only for comments on media owned by the connected
  account.
