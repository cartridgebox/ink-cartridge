import { describe, expect, test } from "vitest";
import { createEngine } from "../../_helpers/factories.js";

describe("processKey snapshots the pipeline before dispatch", () => {
	test("adding a higher-weight stage does not re-run the current stage", () => {
		const engine = createEngine();
		const calls: string[] = [];
		let added = false;
		engine.addProcessor(
			{
				id: "probe",
				process() {
					calls.push("probe");
					if (!added) {
						added = true;
						engine.addProcessor(
							{
								id: "high",
								process() {
									calls.push("high");
									return false;
								},
							},
							{ weight: 5500 },
						);
					}
					return false;
				},
			},
			{ weight: 4500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["probe"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["high", "probe"]);
	});

	test("removing an earlier stage still runs the following stage", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.addProcessor(
			{
				id: "victim",
				process() {
					calls.push("victim");
					return false;
				},
			},
			{ weight: 4200 },
		);
		engine.addProcessor(
			{
				id: "remover",
				process() {
					calls.push("remover");
					engine.removeProcessor("global-key-overlay");
					return false;
				},
			},
			{ weight: 4500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["remover", "victim"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["remover", "victim"]);
	});

	test("removing a processor from a later stage keeps it for this key", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.addProcessor(
			{
				id: "late",
				process() {
					calls.push("late");
					return false;
				},
			},
			{ weight: 3500 },
		);
		engine.addProcessor(
			{
				id: "early",
				process() {
					calls.push("early");
					engine.removeProcessor("late");
					return false;
				},
			},
			{ weight: 4500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["early", "late"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["early"]);
	});

	test("adding to a later stage does not run the new processor until the next key", () => {
		const engine = createEngine();
		const calls: string[] = [];
		let added = false;
		engine.addProcessor(
			{
				id: "late",
				process() {
					calls.push("late");
					return false;
				},
			},
			{ weight: 3500 },
		);
		engine.addProcessor(
			{
				id: "early",
				process() {
					calls.push("early");
					if (!added) {
						added = true;
						engine.addProcessor(
							{
								id: "added",
								process() {
									calls.push("added");
									return false;
								},
							},
							{ weight: 3500 },
						);
					}
					return false;
				},
			},
			{ weight: 4500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["early", "late"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["early", "late", "added"]);
	});

	test("adding a same-weight sibling does not run it until the next key", () => {
		const engine = createEngine();
		const calls: string[] = [];
		let added = false;
		engine.addProcessor(
			{
				id: "current",
				process() {
					calls.push("current");
					if (!added) {
						added = true;
						engine.addProcessor(
							{
								id: "sibling",
								process() {
									calls.push("sibling");
									return false;
								},
							},
							{ weight: 3500 },
						);
					}
					return false;
				},
			},
			{ weight: 3500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["current"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["current", "sibling"]);
	});

	test("removing the running processor keeps its stage and later stages", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.addProcessor(
			{
				id: "first",
				process() {
					calls.push("first");
					engine.removeProcessor("first");
					return false;
				},
			},
			{ weight: 3500 },
		);
		engine.addProcessor(
			{
				id: "sibling",
				process() {
					calls.push("sibling");
					return false;
				},
			},
			{ weight: 3500 },
		);
		engine.addProcessor(
			{
				id: "later",
				process() {
					calls.push("later");
					return false;
				},
			},
			{ weight: 2500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["first", "sibling", "later"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["sibling", "later"]);
	});

	test("reweighting a processor inside process applies on the next key", () => {
		const engine = createEngine();
		const calls: string[] = [];
		let moved = false;
		engine.addProcessor(
			{
				id: "mover",
				process() {
					calls.push("mover");
					return false;
				},
			},
			{ weight: 3500 },
		);
		engine.addProcessor(
			{
				id: "early",
				process() {
					calls.push("early");
					if (!moved) {
						moved = true;
						engine.setProcessorWeight("mover", 5500);
					}
					return false;
				},
			},
			{ weight: 4500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["early", "mover"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["mover", "early"]);
	});

	test("resetProcessors keeps the current key on the old pipeline", () => {
		const engine = createEngine();
		const calls: string[] = [];
		engine.addProcessor(
			{
				id: "reset",
				process() {
					calls.push("reset");
					engine.resetProcessors();
					return false;
				},
			},
			{ weight: 4500 },
		);
		engine.addProcessor(
			{
				id: "after",
				process() {
					calls.push("after");
					return false;
				},
			},
			{ weight: 3500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["reset", "after"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual([]);
	});

	test("adding a lower-weight stage applies on the next key", () => {
		const engine = createEngine();
		const calls: string[] = [];
		let added = false;
		engine.addProcessor(
			{
				id: "probe",
				process() {
					calls.push("probe");
					if (!added) {
						added = true;
						engine.addProcessor(
							{
								id: "low",
								process() {
									calls.push("low");
									return false;
								},
							},
							{ weight: 3500 },
						);
					}
					return false;
				},
			},
			{ weight: 4500 },
		);

		engine.processKey("x", {});
		expect(calls).toEqual(["probe"]);

		calls.length = 0;
		engine.processKey("x", {});
		expect(calls).toEqual(["probe", "low"]);
	});
});
