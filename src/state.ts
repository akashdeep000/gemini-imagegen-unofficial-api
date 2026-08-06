import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Optional resume state: { chatId, clientToken } as a plain JSON file.
 * Lets a crashed pipeline continue the same chat (and delete it) on restart.
 */

export interface ResumeState {
	chatId: string;
	rid: string;
	rcId: string;
	clientToken: string;
}

export function loadState(path: string): ResumeState | null {
	try {
		const raw = JSON.parse(readFileSync(resolve(path), "utf8")) as Partial<ResumeState>;
		if (raw.chatId) {
			return {
				chatId: raw.chatId,
				rid: raw.rid ?? "",
				rcId: raw.rcId ?? "",
				clientToken: raw.clientToken ?? "",
			};
		}
	} catch {
		// missing or unparsable
	}
	return null;
}

export function saveState(path: string, state: ResumeState): void {
	const p = resolve(path);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, JSON.stringify(state, null, 2) + "\n");
}

export function clearState(path: string): void {
	try {
		writeFileSync(resolve(path), "");
	} catch {
		// best-effort
	}
}
