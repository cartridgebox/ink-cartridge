import { describe, expect, test } from "vitest";
import { createEngine, makeSyncLayer } from "../../_helpers/factories.js";

const Root = {};
const Child = {};

function setupScreens() {
	const engine = createEngine();
	engine.sync({ pagePath: [Root, Child], layers: [], modalLayers: [] });
	return engine;
}

describe("wildcard penetration and stop rules", () => {
	test("page penetration(['*']) releases every key to the lower screen", () => {
		const engine = setupScreens();
		const calls: string[] = [];
		engine.pushOwner(Root);
		engine.boundKeyboard(["a"], () => calls.push("root"));
		engine.boundKeyboard(["up"], () => calls.push("root-up"));
		engine.popOwner(Root);
		engine.pushOwner(Child);
		engine.boundKeyboard(["a"], () => calls.push("child"));
		engine.boundKeyboard(["up"], () => calls.push("child-up"));
		engine.penetration(["*"]);
		engine.popOwner(Child);

		engine.processKey("a", {});
		engine.processKey("up", {});
		expect(calls).toEqual(["root", "root-up"]);
	});

	test("page stop(['*']) blocks every key from the lower screen", () => {
		const engine = setupScreens();
		const calls: string[] = [];
		engine.pushOwner(Root);
		engine.boundKeyboard(["a"], () => calls.push("root"));
		engine.popOwner(Root);
		engine.pushOwner(Child);
		engine.stop(["*"]);
		engine.popOwner(Child);

		engine.processKey("a", {});
		expect(calls).toEqual([]);
	});

	test("conditional stop(['*']) only blocks while its when passes", () => {
		const engine = setupScreens();
		const calls: string[] = [];
		let editing = false;
		engine.pushOwner(Root);
		engine.boundKeyboard(["a"], () => calls.push("root"));
		engine.popOwner(Root);
		engine.pushOwner(Child);
		engine.stop(["*"], { when: () => editing });
		engine.popOwner(Child);

		engine.processKey("a", {});
		expect(calls).toEqual(["root"]);

		editing = true;
		calls.length = 0;
		engine.processKey("a", {});
		expect(calls).toEqual([]);
	});

	test("layer element penetration(['*']) releases keys to the page", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.sync({
			pagePath: [Root],
			layers: [makeSyncLayer("L", ["e1"])],
			modalLayers: [],
		});
		engine.pushOwner(Root);
		engine.boundKeyboard(["x"], () => calls.push("page"));
		engine.popOwner(Root);
		engine.pushOwner("L");
		engine.boundKeyboard(["x"], () => calls.push("layer"), {
			elementId: "e1",
		});
		engine.penetration(["*"], { elementId: "e1" });
		engine.popOwner("L");

		engine.processKey("x", {});
		expect(calls).toEqual(["page"]);
	});

	test("layer element stop(['*']) keeps in-layer bindings but blocks the page", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.sync({
			pagePath: [Root],
			layers: [makeSyncLayer("L", ["e1"])],
			modalLayers: [],
		});
		engine.pushOwner(Root);
		engine.boundKeyboard(["x"], () => calls.push("page-x"));
		engine.boundKeyboard(["y"], () => calls.push("page-y"));
		engine.popOwner(Root);
		engine.pushOwner("L");
		engine.boundKeyboard(["x"], () => calls.push("layer-x"), {
			elementId: "e1",
		});
		engine.stop(["*"], { elementId: "e1" });
		engine.popOwner("L");

		engine.processKey("x", {});
		engine.processKey("y", {});
		expect(calls).toEqual(["layer-x"]);
	});

	test("stop(['*']) wins over penetration(['*']) on the same layer", () => {
		const engine = setupScreens();
		const calls: string[] = [];
		engine.pushOwner(Root);
		engine.boundKeyboard(["a"], () => calls.push("root"));
		engine.popOwner(Root);
		engine.pushOwner(Child);
		engine.penetration(["*"]);
		engine.stop(["*"]);
		engine.popOwner(Child);

		engine.processKey("a", {});
		expect(calls).toEqual([]);
	});
});
