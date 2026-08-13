# igt

Instagram and LinkedIn MCP server for ChatGPT, Claude, and any MCP client.

Post photos, carousels, and text; reply to comments; moderate comments —
through natural language, over OAuth.

Live at https://igt.apexlinks.workers.dev/mcp

## How it works

Two OAuth layers, like the GitHub connector pattern:

1. The MCP client (ChatGPT, Claude) authenticates against this server using
   OAuth 2.1. The server implements the full protocol with
   `@cloudflare/workers-oauth-provider`: dynamic client registration
   (`/oauth/register`), PKCE S256, refresh tokens, discovery documents.
2. You connect your Instagram or LinkedIn account. The platform token is
   encrypted at rest and never leaves the server.

Tools:

| Tool | What it does |
| --- | --- |
| `ig_account` | Instagram account info, follower count, 24h post quota |
| `ig_media` | List recent Instagram posts |
| `ig_comments` | List comments on an Instagram post |
| `ig_comment_replies` | List replies to an Instagram comment |
| `ig_post_photo` | Publish an Instagram photo (base64 or public URL) |
| `ig_post_carousel` | Publish an Instagram carousel of up to 10 images |
| `ig_reply` | Reply to an Instagram comment |
| `ig_comment` | Comment on an Instagram post |
| `ig_delete_comment` | Delete an Instagram comment |
| `ig_hide_comment` / `ig_show_comment` | Hide or show an Instagram comment |
| `ig_container_status` | Check an Instagram media container's status |
| `li_account` | LinkedIn account info and granted capabilities |
| `li_post` | Publish a text post to LinkedIn |
| `li_post_image` | Publish a post with one image to LinkedIn |
| `li_comments` | List comments on a LinkedIn post |
| `li_comment` | Comment on a LinkedIn post |
| `li_reply` | Reply to a LinkedIn comment |
| `li_delete_comment` | Delete a LinkedIn comment |

LinkedIn comment tools exist but stay gated: LinkedIn only grants comment
permissions (`w_member_social_feed`) after app review. Posting works out of
the box. The tools tell you when a permission is missing.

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

### 2. LinkedIn app

1. Go to https://www.linkedin.com/developers and create an app.
2. Add the products "Share on LinkedIn" (self-serve, grants
   `w_member_social`) and "Sign In with LinkedIn using OpenID Connect"
   (grants `openid` and `profile`).
3. In the app's Auth settings, add the redirect URI:
   `https://igt.apexlinks.workers.dev/li/callback`
4. To enable the comment tools later, apply for the restricted
   `w_member_social_feed` permission in the LinkedIn developer portal.
   Until it is granted, comment tools report the missing permission.

### 3. Secrets

```bash
wrangler secret put IG_CLIENT_SECRET
wrangler secret put IG_AES_KEY        # 32 random bytes as 64 hex chars
wrangler secret put IG_CLIENT_ID
wrangler secret put LI_CLIENT_SECRET
wrangler secret put LI_CLIENT_ID
```

`IG_AES_KEY` encrypts both Instagram and LinkedIn tokens at rest in KV.

### 4. Deploy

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
approve the client, pick Instagram or LinkedIn, log in on that platform, and
the grant is created. Tokens refresh automatically (Instagram long-lived
tokens last 60 days; LinkedIn access tokens last 60 days and refresh tokens
refresh them for as long as they are valid).

## Notes and limits

- Instagram posts count against Instagram's API limit: 100 per rolling 24
  hours.
- Image uploads go through this server (base64 images are served from KV for
  48 hours while Instagram fetches them) or directly via a public `image_url`.
  LinkedIn images are uploaded directly to LinkedIn's upload endpoint.
- The Instagram token is scoped to the permissions requested at login:
  `instagram_business_basic`, `instagram_business_content_publish`,
  `instagram_business_manage_comments`.
- The LinkedIn token requests `openid`, `profile`, and `w_member_social`.
  Comment tools additionally need `w_member_social_feed`, which requires app
  review.
- Deleting an Instagram comment works only for comments on media owned by the
  connected account.
