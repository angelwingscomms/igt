import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { AuthHandler } from "./auth";
import { create_server, env_storage } from "./mcp";

const mcp_handler = createMcpHandler(create_server) as unknown as (
	request: Request,
	env: unknown,
	ctx: ExecutionContext,
) => Promise<Response>;

const apiHandler = {
	async fetch(request: Request, env: unknown, ctx: ExecutionContext) {
		return env_storage.run(env as never, () => mcp_handler(request, env, ctx));
	},
};

export default new OAuthProvider({
	authorizeEndpoint: "/authorize",
	tokenEndpoint: "/oauth/token",
	clientRegistrationEndpoint: "/oauth/register",
	apiRoute: "/mcp",
	apiHandler: apiHandler as never,
	defaultHandler: {
		async fetch(request: Request, env: unknown, ctx: ExecutionContext) {
			return AuthHandler.fetch(request, env as never, ctx);
		},
	},
});