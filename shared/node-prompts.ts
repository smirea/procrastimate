/**
 * What a user pastes into their AI agent to put their space on their own Cloudflare account, and to update it there.
 * The account service fills in who they are and where it lives, and both clients show the text it answers, so a
 * change here reaches every client with the next deploy. The repository is public, and `scripts/deploy-node.ts` does
 * the work, so the prompt stays a few commands long.
 */

const REPOSITORY = 'https://github.com/smirea/procrastimate';

export type NodePrompts = { setup: string; update: string };

export function nodePrompts(issuer: string, userId: string): NodePrompts {
	const setup = `Set up my own ProcrastiMate data node on my Cloudflare account. It holds my tasks instead of ProcrastiMate's servers, and everything it needs runs on Cloudflare's free plan.

1. You need git and bun (https://bun.sh). Install whichever is missing.
2. Clone ${REPOSITORY} into ~/procrastimate-node and run \`bun install\` there. Keep the folder: updates run from it.
3. Check that \`bunx wrangler whoami\` shows my Cloudflare account. If it does not, run \`bunx wrangler login\` and wait while I approve it in the browser. I have no account yet? Send me to https://dash.cloudflare.com/sign-up first; the free plan is enough.
4. Run \`bun run deploy:node --owner ${userId} --issuer ${issuer}\`. It prints the node's address, like https://procrastimate-node.<my-subdomain>.workers.dev. If it says the account needs a workers.dev subdomain, register one as it suggests and run it again.
5. Check the node: \`curl <address>/api/node\` must answer JSON whose "owner" is "${userId}" and whose "issuer" is "${issuer}".
6. Tell me the address. I paste it into ProcrastiMate where it asks for my node.

Ask me before this one, since it needs a payment method on the Cloudflare account even though it stays free at this size: to keep photos and files on tasks, and a daily backup, run step 4 again with \`--files\` added, which makes an R2 bucket for them.

Change no file in the repository, and deploy nothing but this node.`;
	const update = `Update my ProcrastiMate data node to the newest version.

1. In ~/procrastimate-node (clone ${REPOSITORY} there and run \`bun install\` if it is gone), run \`git pull\` and \`bun install\`.
2. Run \`bun run deploy:node\`. It remembers the settings from setup. If it asks for them, they are \`--owner ${userId} --issuer ${issuer}\`, plus \`--files\` if my node stores attachments.
3. Check it: \`curl <address>/api/node\` must answer JSON whose "version" is the commit \`git rev-parse HEAD\` prints.

Change no file in the repository, and deploy nothing but this node.`;
	return { setup, update };
}
