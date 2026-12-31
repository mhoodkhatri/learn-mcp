import { env } from "cloudflare:workers";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";

// The address of the MCP endpoint. Every token is made for this one address (its "audience"),
// so a token issued for another server is refused here, and ours is refused there.
export const MCP_RESOURCE = `${env.BETTER_AUTH_URL}/mcp`;

// The roles a member of a company can have. The company's creator is an admin.
export type Role = "admin" | "member";

/** How long an invitation can be accepted: 48 hours. */
export const INVITATION_SECONDS = 48 * 60 * 60;

/**
 * Looks up one user's membership in one company, straight from the database.
 * We ask the database every time instead of trusting a role saved earlier,
 * so removing or demoting someone takes effect on their next request.
 */
export async function findMembership(userId: string, orgId: string): Promise<{ role: Role } | null> {
  const row = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  return { role: row.role === "admin" ? "admin" : "member" };
}

async function countMemberships(userId: string): Promise<number> {
  const row = await env.AUTH_DB.prepare("SELECT COUNT(*) AS n FROM member WHERE userId = ?").bind(userId).first<{ n: number }>();
  return row?.n ?? 0;
}

// Created once, when the Worker starts. It holds settings, not request data, so sharing it is safe.
export const auth = betterAuth({
  // Where this server lives. The auth routes are under /api/auth (Better Auth's default).
  baseURL: env.BETTER_AUTH_URL,
  // Signs session cookies and the sign-in page links. It comes from .dev.vars or a Worker secret, never the code.
  secret: env.BETTER_AUTH_SECRET,
  // The D1 database from cloudflare.config.ts. Better Auth talks to D1 directly.
  database: env.AUTH_DB,

  // People sign in with an email address and a password. Passwords are stored hashed, never as text.
  emailAndPassword: { enabled: true, minPasswordLength: 10 },

  // The JWT plugin adds its own /token route for browser sessions. We don't use it, and
  // it shares the key that signs MCP access tokens, so it's turned off (as Better Auth's MCP docs say).
  // The organization plugin also lets a signed-in browser invite, remove, leave and change roles. Those are
  // turned off too: invite_member and remove_member are the only way, so their checks can't be walked around.
  disabledPaths: ["/token", "/organization/invite-member", "/organization/remove-member", "/organization/leave", "/organization/update-member-role"],

  // Refuse a POST that carries our cookies but comes from another website. This is already the default,
  // except in tests, where Better Auth would skip it. Saying it here lets the tests prove it.
  advanced: { disableOriginCheck: false },

  plugins: [
    // Companies (organizations), their members and roles. "creatorRole" makes whoever creates
    // a company its admin; the plugin's own default would call them "owner".
    organization({
      creatorRole: "admin",
      invitationExpiresIn: INVITATION_SECONDS,
      // Anyone can sign up with someone else's address, so matching the invited address is not enough:
      // the address must also be verified. Better Auth doesn't ask for that by default.
      requireEmailVerificationOnInvitation: true,
      organizationHooks: {
        // Runs after Better Auth's own checks (right address, verified, still open, not expired), just before joining.
        beforeAcceptInvitation: async ({ invitation, user }) => {
          const inviter = await findMembership(invitation.inviterId, invitation.organizationId);
          if (inviter?.role !== "admin") {
            throw new APIError("FORBIDDEN", { message: "The person who invited you is no longer an admin of this company. Ask for a new invitation." });
          }
          if (await findMembership(user.id, invitation.organizationId)) {
            throw new APIError("BAD_REQUEST", { message: "You are already a member of this company." });
          }
        },
      },
    }),

    // Signs access tokens as JWTs and publishes the public keys (JWKS) to check them.
    // disableSettingJwtHeader: don't also hand session JWTs to the browser.
    jwt({ disableSettingJwtHeader: true }),

    // The OAuth server for MCP. It issues tokens bound to MCP_RESOURCE and serves the
    // discovery documents (/.well-known/...) that tell Claude and ChatGPT where to sign in.
    mcp({
      resource: MCP_RESOURCE,
      // Our own pages, served by src/pages.ts.
      loginPage: "/sign-in",
      consentPage: "/consent",
      // openid and profile identify the person; offline_access lets the app refresh its
      // token without asking them to sign in again every hour.
      scopes: ["openid", "profile", "email", "offline_access"],

      // Dynamic Client Registration: the older way for an app to introduce itself, by
      // POSTing to /oauth2/register. The 2026-07-28 spec prefers CIMD (below) and keeps DCR
      // as an allowed fallback for apps that don't support CIMD yet. An open registration
      // only creates a client record; the person still has to sign in and approve it.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access"],
      // "infer" decides from the redirect address whether the app is a website or runs on the
      // person's computer (like the MCP Inspector on localhost), instead of assuming a website.
      clientRegistrationDefaultApplicationType: "infer",

      // After sign-in and before consent, a person who belongs to more than one company
      // picks which one to connect as. The choice is saved with their consent and goes into the token.
      postLogin: {
        page: "/select-company",
        shouldRedirect: async ({ user, session, isContinuation }) => {
          const activeOrg = session.activeOrganizationId as string | null | undefined;
          const activeIsValid = activeOrg ? (await findMembership(user.id, activeOrg)) !== null : false;
          if (!activeIsValid) return true;
          // The first time through, ask anyone with a choice to make it.
          if (!isContinuation && (await countMemberships(user.id)) > 1) return true;
          return false;
        },
        // The company this consent (and every token from it) belongs to.
        consentReferenceId: async ({ user, session }) => {
          const activeOrg = session.activeOrganizationId as string | null | undefined;
          if (!activeOrg || !(await findMembership(user.id, activeOrg))) {
            throw new Error("Choose a company you belong to before connecting.");
          }
          return activeOrg;
        },
      },

      // Puts the chosen company into the access token as org_id. The server later reads the
      // company from here, the verified token, and never from anything the model sends.
      customAccessTokenClaims: async ({ user, referenceId }) => {
        if (!user || !referenceId) return {};
        if (!(await findMembership(user.id, referenceId))) {
          throw new Error("This user is no longer a member of the company they connected with.");
        }
        return { org_id: referenceId };
      },
    }),

    // Client ID Metadata Documents: the app's client ID is a URL to a file that describes it.
    // "mcp-2026-07-28" applies the rules from the MCP spec version this bootcamp follows.
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
  ],

  databaseHooks: {
    user: {
      create: {
        // Every new user gets a personal company, with themselves as its admin, so nobody
        // is ever signed in without a tenant.
        after: async (user, ctx) => {
          if (!ctx) return;
          const now = new Date();
          const company = await ctx.context.adapter.create<{ id: string }>({
            model: "organization",
            data: { name: `${user.name}'s company`, slug: `personal-${user.id.toLowerCase()}`, createdAt: now },
          });
          await ctx.context.adapter.create({
            model: "member",
            data: { organizationId: company.id, userId: user.id, role: "admin", createdAt: now },
          });
          // Better Auth runs this hook after the sign-up's first session already exists,
          // so start that session in the new company too.
          await ctx.context.adapter.updateMany({
            model: "session",
            where: [{ field: "userId", value: user.id }],
            update: { activeOrganizationId: company.id },
          });
        },
      },
    },
    session: {
      create: {
        // A new session starts in one of the user's companies, so a user with just one
        // company never sees the company picker.
        before: async (session, ctx) => {
          if (!ctx) return;
          const membership = await ctx.context.adapter.findOne<{ organizationId: string }>({
            model: "member",
            where: [{ field: "userId", value: session.userId }],
          });
          return { data: { ...session, activeOrganizationId: membership?.organizationId ?? null } };
        },
      },
    },
  },
});
