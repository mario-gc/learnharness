/**
 * THE thinking-level vocabulary (custom thinking levels wave, 2026-12-06):
 * one canonical name list shared by the settings record, the custom
 * endpoint's per-model pins and the editor — so the read-side sanitizer,
 * the strict PATCH parser and Pi's `thinkingLevelMap` can never drift.
 *
 * Pi's ladder (pi-ai 1.7.0): `off, minimal, low, medium, high, xhigh, max`.
 * A reasoning model without a map offers `off`…`high`; `xhigh` and `max`
 * appear ONLY when the map names a provider value for them (an explicit
 * `null` hides a level, an absent key keeps Pi's default). `off` maps to
 * the wire value `none`.
 *
 * Browser-safe: pure logic + Pi types only (all imports are type-only).
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ThinkingLevelMap } from "@earendil-works/pi-ai";

/** Pi's canonical order — also the order every predicate indexes. */
export const THINKING_LEVEL_NAMES = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const satisfies readonly ThinkingLevel[];

/** The valid-levels tail every rejection carries (the UI shows it; the
 *  PATCH 400 names the field and these names). */
const VALID_LEVELS_TEXT = `valid levels: ${THINKING_LEVEL_NAMES.join(", ")}`;

/** A parsed-or-rejected thinking-level write. */
export type ThinkingLevelsResult =
	| { ok: true; levels: ThinkingLevel[] }
	| { ok: false; error: string };

/** Strict guard for a CANONICAL (lowercase) level name. Case-insensitive
 *  input is normalized first (normalizeThinkingLevels / parse*). */
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && (THINKING_LEVEL_NAMES as readonly string[]).includes(value);
}

/** READ-SIDE sanitizer (clamp-never-reject): accepts level names
 *  case-insensitively (surrounding whitespace ignored), drops invalid
 *  entries, deduplicates, and returns canonical order. A non-array or an
 *  empty valid result resolves `undefined` (no pin — behavior unchanged). */
export function normalizeThinkingLevels(raw: unknown): ThinkingLevel[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const kept = new Set<ThinkingLevel>();
	for (const entry of raw) {
		if (typeof entry !== "string") continue;
		const level = entry.trim().toLowerCase();
		if (isThinkingLevel(level)) kept.add(level);
	}
	if (!kept.size) return undefined;
	return THINKING_LEVEL_NAMES.filter((level) => kept.has(level));
}

/** WRITE-SIDE parser (strict): a nonempty array of unique level names
 *  (case-insensitive), at most seven entries, and at least one level other
 *  than `off` — an off-only pin would expose no thinking at all. Returns
 *  canonical order. The error names the valid levels (the route prefixes
 *  the field and model id). */
export function parseThinkingLevels(raw: unknown): ThinkingLevelsResult {
	if (!Array.isArray(raw)) return { ok: false, error: `must be an array of thinking levels (${VALID_LEVELS_TEXT})` };
	if (!raw.length) return { ok: false, error: `must include at least one thinking level (${VALID_LEVELS_TEXT})` };
	if (raw.length > THINKING_LEVEL_NAMES.length) {
		return { ok: false, error: `must list at most ${THINKING_LEVEL_NAMES.length} thinking levels (${VALID_LEVELS_TEXT})` };
	}
	const kept = new Set<ThinkingLevel>();
	for (const entry of raw) {
		if (typeof entry !== "string") return { ok: false, error: `must contain only level names (${VALID_LEVELS_TEXT})` };
		const level = entry.trim().toLowerCase();
		if (!isThinkingLevel(level)) return { ok: false, error: `contains an unknown level "${entry}" (${VALID_LEVELS_TEXT})` };
		if (kept.has(level)) return { ok: false, error: `lists the level "${level}" more than once (${VALID_LEVELS_TEXT})` };
		kept.add(level);
	}
	if (kept.size === 1 && kept.has("off")) {
		return { ok: false, error: `must include at least one level other than off (${VALID_LEVELS_TEXT})` };
	}
	return { ok: true, levels: THINKING_LEVEL_NAMES.filter((level) => kept.has(level)) };
}

/** UI parser for the comma-separated Levels field: trims entries, treats
 *  blank input as "no pin" (`levels: []`), otherwise applies the same
 *  strict rules as a PATCH body. */
export function parseThinkingLevelInput(text: string): ThinkingLevelsResult {
	const entries = text.split(",").map((entry) => entry.trim()).filter(Boolean);
	if (!entries.length) return { ok: true, levels: [] };
	return parseThinkingLevels(entries);
}

/** Pi's complete `thinkingLevelMap` for an exact level selection: every key
 *  is emitted, selected levels map to their own wire names (`off` → `none`),
 *  and every unselected key maps to `null` (explicitly unsupported — an
 *  omitted `xhigh`/`max` would hide too, but naming every key keeps the
 *  declaration readable and independent of Pi's defaults). */
export function thinkingLevelMapFor(levels: readonly ThinkingLevel[]): Required<ThinkingLevelMap> {
	const selected = new Set<ThinkingLevel>(levels);
	return {
		off: selected.has("off") ? "none" : null,
		minimal: selected.has("minimal") ? "minimal" : null,
		low: selected.has("low") ? "low" : null,
		medium: selected.has("medium") ? "medium" : null,
		high: selected.has("high") ? "high" : null,
		xhigh: selected.has("xhigh") ? "xhigh" : null,
		max: selected.has("max") ? "max" : null,
	};
}
