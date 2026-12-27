import { describe, expect, test } from "vitest";
import { createEngine, makeSyncLayer } from "../../_helpers/factories.js";

const Page = {};
const Other = {};

function setupPage(globalOptions: {
	affectLayer?: boolean;
	cover?: boolean;
	category?: unknown[] | "*";
}) {
	const engine = createEngine();
	engine.sync({ pagePath: [Page], layers: [], modalLayers: [] });
	engine.globalSequence([
		{ keys: ["g", "h"], operate: () => {}, ...globalOptions },
	]);
	return engine;
}

function setupLayer(globalOptions: {
	affectLayer?: boolean;
	cover?: boolean;
}) {
	const engine = createEngine();
	engine.sync({
		pagePath: [Page],
		layers: [makeSyncLayer("L", ["e1"])],
		modalLayers: [],
	});
	engine.globalSequence([
		{ keys: ["g", "h"], operate: () => {}, ...globalOptions },
	]);
	return engine;
}

describe("boundSequence conflicts with cover:false global sequences", () => {
	test("allows a page sequence beside an overlay-phase global sequence", () => {
		const engine = setupPage({ cover: false, affectLayer: true });

		expect(() =>
			engine.boundSequence(["g", "h"], () => {}),
		).not.toThrow();
	});

	test("ignores category for an overlay-phase global sequence", () => {
		for (const category of [[Page], [Other]]) {
			const engine = setupPage({
				cover: false,
				affectLayer: true,
				category,
			});

			expect(() =>
				engine.boundSequence(["g", "h"], () => {}),
			).not.toThrow();
		}
	});

	test("rejects a page sequence beside a screen-phase global sequence", () => {
		for (const category of [undefined, [Page]]) {
			const engine = setupPage({
				cover: false,
				affectLayer: false,
				...(category === undefined ? {} : { category }),
			});

			expect(() =>
				engine.boundSequence(["g", "h"], () => {}),
			).toThrow(/cover: false/);
		}
	});

	test("allows a page sequence when the screen-phase global excludes the page", () => {
		const engine = setupPage({
			cover: false,
			affectLayer: false,
			category: [Other],
		});

		expect(() =>
			engine.boundSequence(["g", "h"], () => {}),
		).not.toThrow();
	});

	test("rejects an overlay sequence beside an overlay-phase global sequence", () => {
		const engine = setupLayer({ cover: false, affectLayer: true });

		engine.pushOwner("L");
		expect(() =>
			engine.boundSequence(["g", "h"], () => {}, { elementId: "e1" }),
		).toThrow(/Overlay "L".*cover: false/);
		engine.popOwner("L");
	});

	test("allows an overlay sequence beside a screen-phase global sequence", () => {
		const engine = setupLayer({ cover: false, affectLayer: false });

		engine.pushOwner("L");
		expect(() =>
			engine.boundSequence(["g", "h"], () => {}, { elementId: "e1" }),
		).not.toThrow();
		engine.popOwner("L");
	});

	test("allows a same-phase binding when cover is true", () => {
		const engine = setupPage({ cover: true, affectLayer: false });

		expect(() =>
			engine.boundSequence(["g", "h"], () => {}),
		).not.toThrow();
	});

	test("keeps the conflict error for malformed runtime category values", () => {
		for (const invalid of ["other", 123, null]) {
			const engine = setupPage({ cover: false, affectLayer: false });
			const entry = {
				keys: ["g", "h"],
				operate: () => {},
				cover: false,
				affectLayer: false,
			};
			// JS hosts can pass values outside the TypeScript type. Keep the
			// conflict error instead of letting `includes` throw a TypeError.
			Reflect.set(entry, "category", invalid);
			engine.globalSequence([entry]);

			expect(() =>
				engine.boundSequence(["g", "h"], () => {}),
			).toThrow(/cover: false/);
		}
	});

	test("lets the overlay-phase global and the page sequence coexist at runtime", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.sync({
			pagePath: [Page],
			layers: [makeSyncLayer("L", ["e1"])],
			modalLayers: [],
		});
		engine.globalSequence([
			{
				keys: ["g", "g"],
				operate: () => calls.push("global"),
				affectLayer: true,
				cover: false,
			},
		]);
		engine.pushOwner(Page);
		engine.boundSequence(["g", "g"], () => calls.push("page"));
		engine.popOwner(Page);

		engine.processKey("g", {});
		engine.processKey("g", {});
		expect(calls).toEqual(["global"]);

		calls.length = 0;
		engine.sync({ pagePath: [Page], layers: [], modalLayers: [] });
		engine.processKey("g", {});
		engine.processKey("g", {});
		expect(calls).toEqual(["page"]);
	});
});
