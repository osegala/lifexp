import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const bytes = path => readFileSync(new URL("../" + path, import.meta.url));

test("production function packages agree on reward, schedule and appearance helpers", () => {
    for (const [module, consumers] of [
        ["task-rewards", ["get-tasks", "complete-task", "create-task", "update-task"]],
        ["task-schedule", ["get-tasks", "complete-task"]],
        ["task-occurrences", ["get-tasks", "complete-task"]],
        ["appearance", ["get-me", "update-me"]],
    ]) {
        const source = name => bytes(`functions/${name}/${module}.mjs`);
        for (const name of consumers.slice(1)) assert.deepEqual(source(name), source(consumers[0]), module);
    }
});

test("calendar packages retain their reviewed shared dependencies", () => {
    for (const [name, modules] of [
        ["get-tasks", ["dates", "task-rules"]],
        ["complete-task", ["dates", "leveling", "activity-streak", "task-completion", "achievements", "building-effects"]],
    ]) {
        for (const module of modules) {
            const layer = ["achievements", "building-effects"].includes(module) ? "progression" : "api";
            assert.deepEqual(bytes(`functions/${name}/${module}.mjs`),
                bytes(`layers/${layer}-shared/nodejs/${module}.mjs`), module);
        }
    }
});
