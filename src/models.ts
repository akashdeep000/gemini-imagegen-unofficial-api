import { GeminiError } from "./errors.js";
import { rpcPartBodies } from "./frames.js";

/**
 * Model discovery.
 *
 * Gemini's web flow selects a model through the `x-goog-ext-525001261-jspb`
 * header, which carries a per-account, per-rollout model id plus internal
 * capacity/model numbers. Hardcoding any of them (as this library used to)
 * works until the next rollout, then every generation returns HTTP 400.
 *
 * One small, stable batchexecute RPC (`otAQ7b`, payload `[]`) returns the
 * account status and the full model list for the signed-in account; headers are
 * rebuilt from it on every session.
 */

/** batchexecute RPC that returns account status plus the model list. */
export const GET_USER_STATUS = "otAQ7b";

/** One model the signed-in account may select. */
export interface GeminiModel {
	/** hex id used in the model-selection header */
	modelId: string;
	/** canonical name, e.g. `gemini-3-pro` */
	modelName: string;
	/** localized name shown in the web UI */
	displayName: string;
	description: string;
	/** tier/capacity value for the header tail */
	capacity: number;
	/** proto field carrying the capacity (12, or 13 on newer tiers) */
	capacityField: number;
	/** internal model number, mirrored into the generation payload */
	modelNumber: number;
	/** alternative names accepted by `resolveModel` */
	aliases: string[];
}

/** Account status code plus the models this session may select. */
export interface UserStatus {
	accountStatus: number | null;
	models: GeminiModel[];
}

const VERSION_RE = /(\d+)(?:\.\d+)?/;
const MODEL_PREFIX_RE = /^gemini-(?:\d+(?:\.\d+)?-)?/;

/** Parse an `otAQ7b` response into account status and models. */
export function parseUserStatus(raw: string): UserStatus {
	const part = rpcPartBodies(raw, GET_USER_STATUS)[0];
	if (part === undefined) throw new GeminiError("GET_USER_STATUS returned no part body");
	const capacity = computeCapacity(flags(at(part, 16)), flags(at(part, 17)));
	const rows = at(part, 15);
	const models: GeminiModel[] = [];
	if (Array.isArray(rows)) {
		for (const row of rows) {
			const model = parseModel(row, capacity.capacity, capacity.field);
			if (model !== null) models.push(model);
		}
	}
	return { accountStatus: whole(at(part, 14)), models };
}

/** Port of the web app's capacity derivation from account tier/capability flags. */
export function computeCapacity(
	tierFlags: readonly number[],
	capabilityFlags: readonly number[],
): { capacity: number; field: number } {
	if (tierFlags.includes(21)) return { capacity: 1, field: 13 };
	if (tierFlags.includes(22)) return { capacity: 2, field: 13 };
	if (capabilityFlags.includes(115)) return { capacity: 4, field: 12 };
	if (tierFlags.includes(16) || capabilityFlags.includes(106)) return { capacity: 3, field: 12 };
	if (tierFlags.includes(8) || capabilityFlags.includes(19)) return { capacity: 2, field: 12 };
	return { capacity: 1, field: 12 };
}

/** Build the `x-goog-ext-525001261-jspb` value for one model. */
export function modelHeader(model: GeminiModel, sessionId: string, thinking = 1): string {
	const tail = model.capacityField === 13 ? `null,${model.capacity}` : `${model.capacity}`;
	return (
		`[1,null,null,null,"${model.modelId}",null,null,0,[4,5,6,8],null,null,${tail},` +
		`null,null,${model.modelNumber},${thinking},"${sessionId}"]`
	);
}

/**
 * Model header for batchexecute calls: no model id, just the session id. The
 * web app sends this on every RPC except StreamGenerate, and Google rejects
 * requests without it on newer builds.
 */
export function batchModelHeader(sessionId: string): string {
	return `[1,null,null,null,null,null,null,null,[4,5,6,8],null,null,null,null,null,null,null,"${sessionId}"]`;
}

/** Resolve a user-supplied name against the discovered registry. */
export function resolveModel(models: readonly GeminiModel[], wanted?: string): GeminiModel | null {
	if (wanted === undefined || wanted.trim() === "") return models[0] ?? null;
	const target = wanted.trim().toLowerCase();
	const exact =
		models.find((model) => model.modelId.toLowerCase() === target) ??
		models.find((model) => model.modelName.toLowerCase() === target) ??
		models.find((model) => model.aliases.includes(target)) ??
		models.find((model) => model.displayName.toLowerCase() === target) ??
		models.find((model) => model.displayName.toLowerCase().includes(target));
	if (exact) return exact;

	// Version-agnostic fallback: `gemini-3-pro` -> `gemini-pro`, and vice versa.
	const normalized = target.replace(MODEL_PREFIX_RE, "").replaceAll("_", "-");
	return (
		models.find((model) => {
			const name = model.modelName.toLowerCase().replace(MODEL_PREFIX_RE, "").replaceAll("_", "-");
			return name === normalized || normalized.split("-").every((part) => name.includes(part));
		}) ?? null
	);
}

function parseModel(row: unknown, capacity: number, capacityField: number): GeminiModel | null {
	if (!Array.isArray(row)) return null;
	const modelId = text(row[0]);
	if (modelId === "") return null;
	const category = text(row[1]) || text(row[10]);
	const display = text(row[11]) || text(row[19]) || text(row[1]);
	const description = text(row[12]) || text(row[2]);
	const modelNumber = whole(row[17]) ?? whole(row[9]) ?? 1;
	const { modelName, aliases } = deriveName(modelId, category, display);
	return {
		modelId,
		modelName,
		displayName: display || category || modelId,
		description,
		capacity,
		capacityField,
		modelNumber,
		aliases,
	};
}

function deriveName(
	modelId: string,
	category: string,
	display: string,
): { modelName: string; aliases: string[] } {
	const aliases = new Set<string>();
	if (modelId !== "") aliases.add(modelId.toLowerCase());
	const categoryClean = category.trim();
	const displayClean = display.trim();
	const major = VERSION_RE.exec(displayClean)?.[1];
	const categorySlug = categoryClean.toLowerCase().replaceAll(" ", "-");
	const displaySlug = displayClean.toLowerCase().replaceAll(" ", "-");
	if (categorySlug !== "") {
		aliases.add(categoryClean.toLowerCase());
		aliases.add(categorySlug);
		aliases.add(`gemini-${categorySlug}`);
		if (major !== undefined) aliases.add(`gemini-${major}-${categorySlug}`);
	}
	if (displaySlug !== "") {
		aliases.add(displayClean.toLowerCase());
		aliases.add(displaySlug);
		aliases.add(`gemini-${displaySlug}`);
	}
	const modelName =
		categorySlug !== ""
			? `gemini-${categorySlug}`
			: displaySlug !== ""
				? `gemini-${displaySlug}`
				: `gemini-${modelId}`;
	aliases.add(modelName);
	return { modelName, aliases: [...aliases].sort() };
}

function at(value: unknown, index: number): unknown {
	return Array.isArray(value) ? value[index] : undefined;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function whole(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function flags(value: unknown): number[] {
	return Array.isArray(value)
		? value.filter((item): item is number => typeof item === "number" && Number.isInteger(item))
		: [];
}
