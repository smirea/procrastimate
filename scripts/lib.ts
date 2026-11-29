/** What the repository scripts share: a process runner. No npm imports. */
import { spawnSync } from 'node:child_process';

/** Runs a command to completion and answers its trimmed stdout. A failure names the command and shows its output. */
export function run(cmd: string[]): string {
	const result = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8' });
	if (result.status !== 0) {
		throw new Error(`\`${cmd.join(' ')}\` failed\n${result.stderr ?? ''}${result.stdout ?? ''}`);
	}
	return (result.stdout ?? '').trim();
}
