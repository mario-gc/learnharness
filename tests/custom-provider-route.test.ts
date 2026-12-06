/**
 * POST /api/custom-provider — the connect policy around manually typed model
 * ids. Two rules earn a route test (the pure pieces live in
 * custom-endpoint.test.ts):
 *   1. Typed ids make a FAILED probe survivable, but never a rejected key.
 *   2. A failed probe never shrinks the snapshot it already stored: that prune
 *      would take the model metadata and the user's pins with it.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { CustomProviderSettings } from "../src/core/settings.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-custom-route-"));
process.env.LH_DATA_DIR = dir;
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
const SETTINGS_FILE = path.join(dir, "settings.json");

const realFetch = globalThis.fetch;
after(() => {
	globalThis.fetch = realFetch;
	fs.rmSync(dir, { recursive: true, force: true });
	delete process.env.LH_DATA_DIR;
	delete process.env.LH_AUTH_FILE;
});

type Route = typeof import("../app/api/custom-provider/route.ts");
let route: Route;
before(async () => {
	route = await import("../app/api/custom-provider/route.ts");
});

const BASE = "http://h/v1";
/** A connected endpoint with two discovered models, a pin on each, one typed id. */
const CONNECTED = {
	version: 1,
	customProvider: {
		baseUrl: BASE,
		authMode: "keyless",
		models: [{ id: "disc-1", context: 131072 }, { id: "disc-2" }],
		overrides: { "disc-1": { context: 200000 }, "disc-2": { maxTokens: 8192 } },
		manualModels: ["m1"],
	},
};

function seed(record: unknown): void {
	fs.writeFileSync(SETTINGS_FILE, JSON.stringify(record, null, "\t"), "utf-8");
}

function stored(): { customProvider?: CustomProviderSettings } {
	return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
}

function answerWith(status: number, statusText: string, body?: unknown): void {
	globalThis.fetch = (async () => (body === undefined ? new Response("nope", { status, statusText }) : Response.json(body))) as typeof fetch;
}

function post(payload: unknown): Promise<Response> {
	return route.POST(
		new Request("http://localhost/api/custom-provider", {
			method: "POST",
			headers: { "content-type": "application/json", origin: "http://localhost", "if-match": route.GET(new Request("http://localhost/api/custom-provider")).headers.get("etag")! },
			body: JSON.stringify({ authMode: payload && typeof payload === "object" && "key" in payload ? "apiKey" : "keyless", ...payload as object }),
		}),
	);
}

/** PATCH /api/custom-provider — replace-whole pins, same origin/etag gates as POST. */
function patch(payload: unknown): Promise<Response> {
	return route.PATCH(
		new Request("http://localhost/api/custom-provider", {
			method: "PATCH",
			headers: { "content-type": "application/json", origin: "http://localhost", "if-match": route.GET(new Request("http://localhost/api/custom-provider")).headers.get("etag")! },
			body: JSON.stringify(payload),
		}),
	);
}

describe("POST /api/custom-provider — typed ids and a failed probe", () => {
	it("a transient failure keeps the stored models, their metadata, and their pins", async () => {
		seed(CONNECTED);
		answerWith(503, "Service Unavailable");

		const res = await post({ baseUrl: BASE, manualModels: "m1" });
		assert.equal(res.status, 200);

		const cp = stored().customProvider;
		assert.deepEqual(cp?.models?.map((m) => m.id), ["disc-1", "disc-2", "m1"]);
		assert.deepEqual(cp?.models?.[0], { id: "disc-1", context: 131072 }, "detected metadata survives");
		assert.deepEqual(cp?.overrides, CONNECTED.customProvider.overrides, "the prune must not fire on a failed probe");
		assert.deepEqual(cp?.manualModels, ["m1"]);
	});

	it("a rejected key fails the connect even when ids are typed", async () => {
		seed(CONNECTED);
		answerWith(401, "Unauthorized");
		const before = stored();

		const res = await post({ baseUrl: BASE, key: "sk-abcdefghijk", manualModels: "m1" });
		assert.equal(res.status, 502);
		assert.deepEqual(stored(), before, "nothing is stored on an auth failure");
	});

	it("a new endpoint with no model list starts from the typed ids alone", async () => {
		seed(CONNECTED);
		answerWith(404, "Not Found");

		const res = await post({ baseUrl: "http://other/v1", manualModels: "y, x" });
		assert.equal(res.status, 200);

		const cp = stored().customProvider;
		assert.deepEqual(cp?.models?.map((m) => m.id), ["x", "y"], "the previous endpoint's models do not follow the URL");
		assert.equal(cp?.overrides, undefined, "no pin survives a list the old pins do not belong to");
		assert.deepEqual(cp?.manualModels, ["y", "x"], "the typed order is kept as typed");
	});

	it("no model list and no typed ids still refuses, with the hint", async () => {
		answerWith(404, "Not Found");

		const res = await post({ baseUrl: BASE });
		assert.equal(res.status, 502);
		const body = (await res.json()) as { error: string };
		assert.match(body.error, /404/);
		assert.match(body.error, /add model IDs manually/);
	});

	it("reconnecting refreshes nested limits in storage and GET without replacing user pins", async () => {
		seed(CONNECTED);
		answerWith(200, "OK", { data: [
			{ id: "disc-1", reasoning: true, limit: { context: 1050000, input: 922000, output: 128000 } },
			{ id: "disc-2", limit: { context: 65536, output: 16384 } },
		] });
		const res = await post({ baseUrl: BASE, manualModels: "disc-1, m1" });
		assert.equal(res.status, 200);
		const models = [
			{ id: "disc-1", reasoning: true, context: 1050000, maxTokens: 128000 },
			{ id: "disc-2", context: 65536, maxTokens: 16384 },
			{ id: "m1" },
		];
		assert.deepEqual((await res.json()).models, models);
		const cp = stored().customProvider!;
		assert.deepEqual(cp.models, models);
		assert.deepEqual(cp.overrides, CONNECTED.customProvider.overrides);
		const get = await route.GET(new Request("http://localhost/api/custom-provider")).json();
		assert.deepEqual(get.models, models);
		assert.deepEqual(get.overrides, CONNECTED.customProvider.overrides);
		// Build from the persisted snapshot: pins win per field, while the
		// unpinned fields use rediscovered values and manual-only ids stay at defaults.
		const { buildOpenAiCompatibleProvider } = await import("../src/server/custom-provider.ts");
		const registered = buildOpenAiCompatibleProvider({ baseUrl: BASE, models: cp.models!, overrides: cp.overrides }).getModels();
		assert.deepEqual(registered.map((model) => [model.id, model.contextWindow, model.maxTokens]), [
			["disc-1", 200000, 128000], ["disc-2", 65536, 8192], ["m1", 8192, 4096],
		]);
	});

	it("a working probe merges the typed ids and keeps discovered metadata", async () => {
		seed(CONNECTED);
		answerWith(200, "OK", { data: [{ id: "disc-1", context_length: 65536 }] });

		const res = await post({ baseUrl: BASE, manualModels: "disc-1, m2" });
		assert.equal(res.status, 200);

		const cp = stored().customProvider;
		assert.deepEqual(cp?.models?.map((m) => m.id), ["disc-1", "m2"]);
		assert.deepEqual(cp?.models?.[0], { id: "disc-1", context: 65536 }, "discovery is not replaced by a bare typed id");
		assert.deepEqual(cp?.overrides, { "disc-1": { context: 200000 } }, "pins follow the ids this connect offers");
		assert.deepEqual(cp?.manualModels, ["disc-1", "m2"]);
	});
});

describe("custom thinking levels — PATCH and reconnect", () => {
	/** An authorized keyless endpoint so piModels() can register the provider. */
	async function seedAuthorized(models: { id: string }[]): Promise<void> {
		const { authorizeFixture } = await import("./helpers/custom-provider-auth.ts");
		seed({ version: 1, customProvider: authorizeFixture({ baseUrl: BASE, authMode: "keyless", models }) });
	}

	it("PATCH stores the exact levels and the live provider reflects them without a reconnect", async () => {
		await seedAuthorized([{ id: "disc-1" }]);
		const { piModels } = await import("../src/agent/models.ts");
		const { getSupportedThinkingLevels } = await import("@earendil-works/pi-ai");
		// The provider is live BEFORE the pin save — default reasoning ladder.
		assert.deepEqual(getSupportedThinkingLevels(piModels().getModel("custom", "disc-1")!), ["off"]);

		const levels = ["off", "low", "high", "max"];
		const res = await patch({ overrides: { "disc-1": { reasoning: false, thinkingLevels: levels } } });
		assert.equal(res.status, 200);
		assert.deepEqual((await res.json()).overrides, { "disc-1": { reasoning: false, thinkingLevels: levels } });
		assert.deepEqual(stored().customProvider?.overrides, { "disc-1": { reasoning: false, thinkingLevels: levels } });

		// No new connect/restart: the next piModels() access re-syncs from the
		// stored record and republishes the pinned map.
		const model = piModels().getModel("custom", "disc-1");
		assert.ok(model, "the provider is registered from the patched record");
		assert.equal(model.reasoning, true, "the level list implies reasoning support");
		assert.deepEqual(getSupportedThinkingLevels(model), levels);
		assert.deepEqual(model.thinkingLevelMap, {
			off: "none",
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: null,
			max: "max",
		});
	});

	it("PATCH rejects an invalid level array with a 400 naming the field and valid levels", async () => {
		seed(CONNECTED);
		const before = stored();
		for (const bad of [["off", "turbo"], ["off"], [], "off, low"]) {
			const res = await patch({ overrides: { "disc-1": { thinkingLevels: bad } } });
			assert.equal(res.status, 400, JSON.stringify(bad));
			const body = (await res.json()) as { error: string };
			assert.match(body.error, /thinkingLevels for disc-1/);
			assert.match(body.error, /valid levels: off, minimal, low, medium, high, xhigh, max/);
		}
		assert.deepEqual(stored(), before, "a rejected PATCH stores nothing");
	});

	it("reconnecting keeps levels for surviving models and prunes removed ids", async () => {
		seed({
			version: 1,
			customProvider: {
				baseUrl: BASE,
				authMode: "keyless",
				models: [{ id: "survivor" }, { id: "removed" }],
				overrides: {
					survivor: { context: 32768, thinkingLevels: ["off", "high"] },
					removed: { thinkingLevels: ["low", "max"] },
				},
			},
		});
		answerWith(200, "OK", { data: [{ id: "survivor", limit: { context: 65536 } }] });

		const res = await post({ baseUrl: BASE });
		assert.equal(res.status, 200);
		assert.deepEqual((await res.json()).models.map((m: { id: string }) => m.id), ["survivor"]);
		assert.deepEqual(stored().customProvider?.overrides, {
			survivor: { context: 32768, thinkingLevels: ["off", "high"] },
		}, "surviving pins keep their levels; removed model ids are pruned");
	});
});
