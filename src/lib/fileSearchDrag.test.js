import test from "node:test";
import assert from "node:assert/strict";
import { createFileSearchDragController } from "./fileSearchDrag.js";

function fixture(startDrag, options = {}) {
  const target = new EventTarget();
  const source = {};
  const calls = [];
  const errors = [];
  const jobs = [];
  const controller = createFileSearchDragController(startDrag || ((path) => {
    calls.push(path);
    return new Promise((resolve, reject) => jobs.push({ resolve, reject }));
  }), { target, onError: (error) => errors.push(error), ...options });
  const down = (overrides = {}) => controller.pointerDown({ button: 0, pointerType: "mouse", isPrimary: true, pointerId: 1, clientX: 10, clientY: 10, currentTarget: source, ...overrides }, "/tmp/a file ü.mov");
  const dispatch = (type, overrides = {}) => {
    target.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, buttons: 1, clientX: 15, clientY: 10, ...overrides }));
  };
  const click = (overrides = {}) => {
    const event = { detail: 1, currentTarget: source, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...overrides };
    controller.captureClick(event);
    return event;
  };
  return { controller, down, dispatch, click, calls, errors, jobs };
}

test("clicks and movement below five pixels still open normally; crossing the threshold starts one file drag", () => {
  const f = fixture();
  f.down();
  f.dispatch("pointermove", { clientX: 14 });
  assert.deepEqual(f.calls, []);
  assert.equal(f.click().prevented, false);
  f.dispatch("pointermove", { clientX: 13, clientY: 14 });
  f.dispatch("pointermove", { clientX: 40 });
  assert.deepEqual(f.calls, ["/tmp/a file ü.mov"]);
  assert.equal(f.click().prevented, true);
  assert.equal(f.click().stopped, true);
  assert.equal(f.click({ currentTarget: {} }).prevented, false);
  assert.equal(f.click({ detail: 0 }).prevented, false);
  f.controller.dispose();
});

test("release, lost button, cancellation, blur and disposal before dragging cancel the gesture", () => {
  for (const action of ["pointerup", "pointercancel", "blur", "lost-button", "dispose"]) {
    const f = fixture();
    f.down();
    if (action === "dispose") f.controller.dispose();
    else if (action === "lost-button") f.dispatch("pointermove", { buttons: 0 });
    else f.dispatch(action);
    f.dispatch("pointermove");
    assert.deepEqual(f.calls, [], action);
    assert.equal(f.click().prevented, false, action);
    f.controller.dispose();
  }
});

test("right clicks, touch, secondary pointers and unrelated pointer movement cannot start a file drag", () => {
  for (const overrides of [{ button: 2 }, { pointerType: "touch" }, { isPrimary: false }]) {
    const f = fixture();
    f.down(overrides);
    f.dispatch("pointermove");
    assert.deepEqual(f.calls, []);
    f.controller.dispose();
  }
  const f = fixture();
  f.down();
  f.dispatch("pointerup", { pointerId: 2 });
  f.dispatch("pointermove", { pointerId: 2 });
  assert.deepEqual(f.calls, []);
  f.dispatch("pointermove");
  assert.equal(f.calls.length, 1);
  f.controller.dispose();
});

test("blocks duplicate sessions until native completion, then allows a fresh click and drag", async () => {
  const f = fixture();
  f.down(); f.dispatch("pointermove");
  f.down(); f.dispatch("pointermove");
  assert.equal(f.calls.length, 1);
  f.jobs[0].resolve(true);
  await Promise.resolve();
  f.down(); f.dispatch("pointermove");
  assert.equal(f.calls.length, 1);
  f.controller.end();
  assert.equal(f.click().prevented, true); // Delayed mouse click from the old drag.
  f.down();
  assert.equal(f.click().prevented, false);
  f.dispatch("pointermove");
  assert.equal(f.calls.length, 2);
  f.controller.dispose();
});

test("late start responses cannot reactivate a completed session or clear a newer one", async () => {
  const f = fixture();
  f.down(); f.dispatch("pointermove");
  f.controller.end();
  f.down(); f.dispatch("pointermove");
  f.jobs[0].resolve(false);
  await Promise.resolve();
  f.down(); f.dispatch("pointermove");
  assert.equal(f.calls.length, 2);
  f.controller.end();
  f.jobs[1].resolve(true);
  await Promise.resolve();
  f.down(); f.dispatch("pointermove");
  assert.equal(f.calls.length, 3);
  f.controller.dispose();
});

test("a released-button response silently resets dragging and a failed start reports the error and permits retry", async () => {
  const f = fixture();
  f.down(); f.dispatch("pointermove");
  f.jobs[0].resolve(false);
  await Promise.resolve();
  assert.deepEqual(f.errors, []);
  f.down(); f.dispatch("pointermove");
  f.jobs[1].reject(new Error("File no longer exists"));
  await Promise.resolve();
  assert.equal(f.errors[0].message, "File no longer exists");
  f.down(); f.dispatch("pointermove");
  assert.equal(f.calls.length, 3);
  f.controller.dispose();
});

test("unmount removes gesture listeners and ignores errors from an in-flight drag", async () => {
  const f = fixture();
  f.down(); f.dispatch("pointermove");
  f.controller.dispose();
  f.jobs[0].reject(new Error("late failure"));
  await Promise.resolve();
  f.down(); f.dispatch("pointermove");
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.errors, []);
});

test("one drag carries the entire captured selection and suppresses its trailing click", () => {
  const f = fixture();
  const paths = ["/tmp/a.mov", "/tmp/b.txt", "/tmp/c.pdf", "/tmp/d.png", "/tmp/e.txt"];
  const payload = { path: paths[2], paths };
  const source = {};
  f.controller.pointerDown({ button: 0, pointerType: "mouse", isPrimary: true, pointerId: 1, clientX: 10, clientY: 10, currentTarget: source }, payload);
  f.dispatch("pointermove");
  f.dispatch("pointermove", { clientX: 50 });
  assert.deepEqual(f.calls, [payload]);
  assert.equal(f.calls[0].paths.length, 5);
  assert.equal(f.click({ currentTarget: source }).prevented, true);
  f.controller.dispose();
});

test("releases a virtual row's drag pin on native completion, rejection, and a released-button response", async () => {
  let ended = 0;
  const f = fixture(null, { onEnd: () => ended++ });
  f.down(); f.dispatch("pointermove");
  f.controller.end();
  assert.equal(ended, 1);
  f.down(); f.dispatch("pointermove");
  f.jobs[0].resolve(false); // An old reply must not release the new row's pin.
  await Promise.resolve();
  assert.equal(ended, 1);
  f.jobs[1].resolve(false);
  await Promise.resolve();
  assert.equal(ended, 2);
  f.down(); f.dispatch("pointermove");
  f.jobs[2].reject(new Error("drag failed"));
  await Promise.resolve();
  assert.equal(ended, 3);
  f.controller.dispose();
});
