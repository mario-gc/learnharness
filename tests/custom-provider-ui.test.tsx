import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { CustomModelOverride } from "../src/core";

const dom = parseHTML("<html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
// React DOM must load after the DOM globals exist, or its input-event support
// detection disables the native input path (Linkedom has no matchMedia/oninput).
const { createRoot } = await import("react-dom/client");
const { KeysSection, CustomEndpointSetup } = await import("../components/settings/keys-section.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLElement | undefined;
/** Every PATCH body the current mount captured. */
let pinPatches: unknown[] = [];

interface PinFixture {
	models?: { id: string }[];
	overrides?: Record<string, CustomModelOverride>;
}

async function mount(setup = false, fixture?: PinFixture) {
	pinPatches = [];
	globalThis.fetch = async (input, init) => {
		const method = init?.method ?? "GET";
		if (method === "PATCH") {
			assert.ok(fixture, "this mount must not save pins");
			const body = JSON.parse(String(init?.body)) as { overrides?: Record<string, CustomModelOverride> };
			pinPatches.push(body);
			return Response.json({ overrides: body.overrides ?? {} }, { headers: { etag: '"saved"' } });
		}
		assert.equal(method, "GET", "polish interactions must not save credentials/settings");
		if (String(input).startsWith("/api/custom-provider")) return Response.json({ baseUrl: "http://fixture.invalid/v1", authMode: "keyless", keySource: "none", keyPresent: false, keyReuseRequired: false, models: fixture?.models ?? [{ id: "fixture-model" }], overrides: fixture?.overrides ?? {}, manualModels: [] }, { headers: { etag: '"fixture"' } });
		return Response.json({ keys: [], providers: [] });
	};
	host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider>{setup ? <CustomEndpointSetup onSaved={() => assert.fail("unexpected save")} /> : <KeysSection />}</InteractionLayersProvider>));
	if (!setup) await click("custom-endpoint-row-btn");
}
function element(id: string) { const node = document.querySelector<HTMLElement>(`[data-testid="${id}"]`); assert.ok(node, id); return node; }
async function click(id: string) { await act(async () => element(id).dispatchEvent(new dom.window.Event("click", { bubbles: true }))); }
async function type(id: string, value: string) {
	await act(async () => {
		const input = element(id) as HTMLInputElement;
		input.focus?.();
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}
async function settle(condition: () => boolean, description: string) {
	for (let i = 0; i < 100; i++) {
		if (condition()) return;
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
	}
	assert.ok(condition(), description);
}
async function selectMode(value: string) {
	const select = element("custom-auth-mode");
	Object.defineProperty(select, "value", { value, configurable: true });
	await act(async () => select.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
}
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined; globalThis.fetch = originalFetch; });
for (const setup of [false, true]) {
	test(`${setup ? "Setup" : "Settings"} hides key input in Keyless and reveals it only in API key mode`, async () => {
		await mount(setup);
		assert.equal(document.querySelector('[data-testid="custom-key-input"]'), null);
		await selectMode("apiKey"); assert.equal(element("custom-key-input").getAttribute("type"), "password");
		await selectMode("keyless"); assert.equal(document.querySelector('[data-testid="custom-key-input"]'), null);
		assert.ok(element("custom-save"));
	});
}
test("custom model rows add an optional Levels input without disturbing the existing controls", async () => {
	await mount();
	const row = element("custom-pin-row-fixture-model");
	const levels = element("custom-pin-levels-fixture-model") as HTMLInputElement;
	assert.equal(levels.getAttribute("aria-label"), "fixture-model thinking levels");
	assert.equal(levels.getAttribute("placeholder"), "off, minimal, low, medium, high, xhigh, max");
	assert.equal(levels.value, "", "blank means no level pin");
	assert.ok(levels.classList.contains("font-mono"), "levels text matches the numeric pins");
	const firstLine = row.firstElementChild!;
	assert.deepEqual(
		Array.from(firstLine.querySelectorAll("[data-testid]")).map((node) => node.getAttribute("data-testid")),
		["custom-pin-context-fixture-model", "custom-pin-maxtokens-fixture-model", "custom-pin-reasoning-fixture-model"],
		"existing controls keep their order",
	);
	assert.equal(levels.parentElement?.parentElement, row, "Levels sits on the row's second line");
	const help = element("custom-levels-help");
	assert.equal(help.parentElement, element("custom-help"));
	assert.match(help.textContent ?? "", /valid names are off, minimal, low, medium, high, xhigh, max/);
	assert.match(help.textContent ?? "", /standard set \(off, minimal, low, medium, high\)/);
	assert.match(help.textContent ?? "", /does not verify backend support/);
});
test("Setup never grows a pin editor or its Levels help", async () => {
	await mount(true);
	assert.equal(document.querySelector('[data-testid="custom-pin-levels-fixture-model"]'), null);
	assert.equal(document.querySelector('[data-testid="custom-levels-help"]'), null);
});
test("saving Levels sends an exact thinkingLevels array and reseeds from the server echo", async () => {
	await mount(false, {});
	await type("custom-pin-levels-fixture-model", "off, low, high, max");
	const save = element("custom-pins-save") as HTMLButtonElement;
	assert.equal(save.disabled, false, "a valid levels edit dirties the pins");
	await click("custom-pins-save");
	await settle(() => pinPatches.length === 1, "save PATCHed the pins");
	assert.deepEqual(pinPatches[0], { overrides: { "fixture-model": { thinkingLevels: ["off", "low", "high", "max"] } } });
	await settle(() => (element("custom-pin-levels-fixture-model") as HTMLInputElement).value === "off, low, high, max", "drafts reseed from the server echo");
});
test("whitespace and case normalize before the Levels PATCH", async () => {
	await mount(false, {});
	await type("custom-pin-levels-fixture-model", " Off , LOW ,high, max ");
	await click("custom-pins-save");
	await settle(() => pinPatches.length === 1, "save PATCHed the pins");
	assert.deepEqual(pinPatches[0], { overrides: { "fixture-model": { thinkingLevels: ["off", "low", "high", "max"] } } });
});
test("clearing Levels omits thinkingLevels while keeping sibling pins", async () => {
	await mount(false, { overrides: { "fixture-model": { context: 4096, thinkingLevels: ["off", "low"] } } });
	const levels = element("custom-pin-levels-fixture-model") as HTMLInputElement;
	assert.equal(levels.value, "off, low", "drafts seed from stored levels");
	await type("custom-pin-levels-fixture-model", "");
	await click("custom-pins-save");
	await settle(() => pinPatches.length === 1, "save PATCHed the pins");
	assert.deepEqual(pinPatches[0], { overrides: { "fixture-model": { context: 4096 } } });
});
test("invalid Levels text disables Save limits and names the valid levels", async () => {
	await mount(false, {});
	const save = element("custom-pins-save") as HTMLButtonElement;
	await type("custom-pin-levels-fixture-model", "off, turbo");
	const alert = element("custom-pins-levels-error");
	assert.equal(alert.getAttribute("role"), "alert");
	assert.match(alert.textContent ?? "", /contains an unknown level "turbo"/);
	assert.match(alert.textContent ?? "", /valid levels: off, minimal, low, medium, high, xhigh, max/);
	assert.match(alert.textContent ?? "", /at least one level other than off/i);
	assert.equal(save.disabled, true);
	await click("custom-pins-save");
	assert.equal(pinPatches.length, 0, "an invalid list cannot be saved");
	await type("custom-pin-levels-fixture-model", "off");
	assert.match(element("custom-pins-levels-error").textContent ?? "", /must include at least one level other than off/);
	assert.equal(save.disabled, true, "an off-only list is invalid");
	await type("custom-pin-levels-fixture-model", "off, low");
	assert.equal(document.querySelector('[data-testid="custom-pins-levels-error"]'), null, "a valid list clears the alert");
	assert.equal(save.disabled, false, "a valid list re-enables Save limits");
});
test("model controls use approved effort labels, right-align Save limits, and group help below", async () => {
	await mount();
	const select = element("custom-pin-reasoning-fixture-model");
	assert.equal(select.getAttribute("aria-label"), "fixture-model reasoning effort support");
	assert.deepEqual(Array.from(select.children).map(option => option.textContent), ["Reasoning effort: Use reported", "Reasoning effort: Supported", "Reasoning effort: Not supported"]);
	assert.deepEqual(Array.from(select.children).map(option => option.getAttribute("value")), ["", "on", "off"], "capability values unchanged");
	const save = element("custom-pins-save"); assert.ok(save.classList.contains("ml-auto")); assert.equal(save.parentElement!.lastElementChild, save);
	const help = element("custom-help"); assert.equal(element("custom-budget-help").parentElement, help); assert.equal(element("custom-reasoning-help").parentElement, help);
	const children = Array.from(element("custom-endpoint-editor").children); assert.ok(children.indexOf(help) > children.indexOf(element("custom-pins")));
	assert.match(help.textContent ?? "", /do not resize backend context/); assert.match(help.textContent ?? "", /Off may not disable/);
});
