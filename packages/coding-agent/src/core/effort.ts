import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import {
	onProfileChange,
	resolveEffectiveProfile,
	type EffectiveProfileOptions,
} from "./profile.ts";
import { ProfileScopedState } from "./profile-state.ts";

export const THINKING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const satisfies readonly ThinkingLevel[];

export interface EffortTarget {
	setThinkingLevel(level: ThinkingLevel): void;
}

function decodeThinkingLevel(value: unknown): ThinkingLevel | undefined {
	return typeof value === "string" && THINKING_LEVELS.includes(value as ThinkingLevel)
		? (value as ThinkingLevel)
		: undefined;
}

/** Validate an externally supplied thinking level without widening its type. */
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return decodeThinkingLevel(value) !== undefined;
}

/**
 * Global profile-keyed thinking preference with trusted profile defaults.
 *
 * A saved choice wins over the effective profile's declared `effort` value.
 * Project profile values are therefore unreachable until project trust is explicit.
 */
export class EffortPreferences {
	readonly #options: EffectiveProfileOptions;
	readonly #state: ProfileScopedState<ThinkingLevel>;

	constructor(options: EffectiveProfileOptions) {
		this.#options = { ...options };
		this.#state = new ProfileScopedState({
			...options,
			domain: "effort",
			decode: decodeThinkingLevel,
		});
	}

	get path(): string {
		return this.#state.path;
	}

	readStored(): ThinkingLevel | undefined {
		return this.#state.read();
	}

	write(level: ThinkingLevel): void {
		this.#state.write(level);
	}

	/** Return saved choice, then validated effective profile default. */
	resolve(): ThinkingLevel | undefined {
		return this.readStored() ?? decodeThinkingLevel(resolveEffectiveProfile(this.#options).body["effort"]);
	}

	/** Apply current effective preference when one exists. */
	restore(target: EffortTarget): ThinkingLevel | undefined {
		const level = this.resolve();
		if (level !== undefined) target.setThinkingLevel(level);
		return level;
	}

	/** Re-apply a changed effective profile choice; caller owns lifecycle disposal. */
	onProfileChange(target: EffortTarget): () => void {
		return onProfileChange(this.#options, () => {
			this.restore(target);
		});
	}
}
