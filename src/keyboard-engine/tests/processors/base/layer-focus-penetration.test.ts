import { describe, expect, it, vi } from "vitest";
import { createEngine, makeSyncLayer } from "../../_helpers/factories.js";

const Page = {};

function setupLayer(order: string[] = ["a", "b"]) {
	const engine = createEngine();
	engine.sync({
		pagePath: [Page],
		layers: [makeSyncLayer("L", order)],
		modalLayers: [],
	});
	return engine;
}

describe("focus-target penetration scope in a layer", () => {
	it.each([
		["a", "b"],
		["b", "a"],
	])(
		"lets a sibling bind a key penetrated by another element's focus target (%s first)",
		(first, second) => {
			const engine = setupLayer([first, second]);
			const targetHandler = vi.fn();
			const siblingHandler = vi.fn();

			engine.pushOwner("L");
			engine.boundKeyboard(["j"], targetHandler, {
				elementId: "a",
				focusId: "searchInput",
			});
			engine.penetration(["j"], { elementId: "a", focusId: "searchInput" });
			engine.boundKeyboard(["j"], siblingHandler, { elementId: "b" });
			engine.popOwner("L");

			expect(engine.processKey("j", {})).toBe(true);
			expect(targetHandler).not.toHaveBeenCalled();
			expect(siblingHandler).toHaveBeenCalledTimes(1);
		},
	);

	it("keeps the key transparent for the target itself and passes it to the page", () => {
		const engine = setupLayer(["a"]);
		const targetHandler = vi.fn();
		const pageHandler = vi.fn();

		engine.pushOwner("L");
		engine.boundKeyboard(["j"], targetHandler, {
			elementId: "a",
			focusId: "searchInput",
		});
		engine.penetration(["j"], { elementId: "a", focusId: "searchInput" });
		engine.popOwner("L");
		engine.pushOwner(Page);
		engine.boundKeyboard(["j"], pageHandler);
		engine.popOwner(Page);

		engine.processKey("j", {});
		expect(targetHandler).not.toHaveBeenCalled();
		expect(pageHandler).toHaveBeenCalledTimes(1);
	});

	it("does not hide a penetrated name from siblings when other names remain", () => {
		const engine = createEngine({
			normalizeKeyNames: (input) =>
				input === "S" ? ["shift+s", "S"] : [input],
		});
		engine.sync({
			pagePath: [Page],
			layers: [makeSyncLayer("L", ["a", "b"])],
			modalLayers: [],
		});
		const targetHandler = vi.fn();
		const siblingHandler = vi.fn();

		engine.pushOwner("L");
		engine.boundKeyboard(["shift+s"], targetHandler, {
			elementId: "a",
			focusId: "searchInput",
		});
		engine.boundKeyboard(["shift+s"], siblingHandler, { elementId: "b" });
		engine.penetration(["shift+s"], {
			elementId: "a",
			focusId: "searchInput",
		});
		engine.popOwner("L");

		expect(engine.processKey("S", {})).toBe(true);
		expect(targetHandler).not.toHaveBeenCalled();
		expect(siblingHandler).toHaveBeenCalledTimes(1);
	});

	it("scopes a named-group target's penetration the same way", () => {
		const engine = setupLayer(["a", "b"]);
		const targetHandler = vi.fn();
		const siblingHandler = vi.fn();
		const focus = { group: "form", focusId: "searchInput" };

		engine.pushOwner("L");
		engine.boundKeyboard(["j"], targetHandler, {
			elementId: "a",
			focusId: focus,
		});
		engine.penetration(["j"], { elementId: "a", focusId: focus });
		engine.boundKeyboard(["j"], siblingHandler, { elementId: "b" });
		engine.popOwner("L");

		expect(engine.processKey("j", {})).toBe(true);
		expect(targetHandler).not.toHaveBeenCalled();
		expect(siblingHandler).toHaveBeenCalledTimes(1);
	});

	it("keeps element-level penetration layer-wide", () => {
		const engine = setupLayer(["a", "b"]);
		const aHandler = vi.fn();
		const bHandler = vi.fn();
		const pageHandler = vi.fn();

		engine.pushOwner("L");
		engine.penetration(["x"], { elementId: "a" });
		engine.boundKeyboard(["x"], aHandler, { elementId: "a" });
		engine.boundKeyboard(["x"], bHandler, { elementId: "b" });
		engine.popOwner("L");
		engine.pushOwner(Page);
		engine.boundKeyboard(["x"], pageHandler);
		engine.popOwner(Page);

		engine.processKey("x", {});
		expect(aHandler).not.toHaveBeenCalled();
		expect(bHandler).not.toHaveBeenCalled();
		expect(pageHandler).toHaveBeenCalledTimes(1);
	});

	it("leaves other keys broadcast to every element", () => {
		const engine = setupLayer(["a", "b"]);
		const targetHandler = vi.fn();
		const siblingHandler = vi.fn();

		engine.pushOwner("L");
		engine.boundKeyboard(["k"], targetHandler, {
			elementId: "a",
			focusId: "searchInput",
		});
		engine.penetration(["j"], { elementId: "a", focusId: "searchInput" });
		engine.boundKeyboard(["k"], siblingHandler, { elementId: "b" });
		engine.popOwner("L");

		expect(engine.processKey("k", {})).toBe(true);
		expect(targetHandler).toHaveBeenCalledTimes(1);
		expect(siblingHandler).toHaveBeenCalledTimes(1);
	});

	it("honors a target rule's when condition", () => {
		const engine = setupLayer(["a"]);
		const targetHandler = vi.fn();

		engine.pushOwner("L");
		engine.boundKeyboard(["j"], targetHandler, {
			elementId: "a",
			focusId: "searchInput",
		});
		engine.penetration(["j"], {
			elementId: "a",
			focusId: "searchInput",
			when: () => false,
		});
		engine.popOwner("L");

		expect(engine.processKey("j", {})).toBe(true);
		expect(targetHandler).toHaveBeenCalledTimes(1);
	});
});
