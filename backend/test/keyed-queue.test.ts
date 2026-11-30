import { describe, expect, it } from "vitest";
import { createKeyedQueue } from "../src/keyed-queue.js";

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe("createKeyedQueue", () => {
  it("runs tasks under one key strictly in submission order", async () => {
    const queue = createKeyedQueue();
    const gate = deferred();
    const log: string[] = [];
    const first = queue.run("p", async () => {
      log.push("first:start");
      await gate.promise;
      log.push("first:end");
    });
    const second = queue.run("p", () => {
      log.push("second");
      return Promise.resolve();
    });
    await Promise.resolve();
    expect(log).toEqual(["first:start"]);
    gate.resolve();
    await Promise.all([first, second]);
    expect(log).toEqual(["first:start", "first:end", "second"]);
  });

  it("lets different keys run independently", async () => {
    const queue = createKeyedQueue();
    const gate = deferred();
    const blocked = queue.run("a", () => gate.promise);
    await expect(queue.run("b", () => Promise.resolve("b done"))).resolves.toBe("b done");
    gate.resolve();
    await blocked;
  });

  it("keeps the chain going after a failure and reports it to its caller only", async () => {
    const queue = createKeyedQueue();
    const failed = queue.run("p", () => Promise.reject(new Error("boom")));
    const next = queue.run("p", () => Promise.resolve("ok"));
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("forgets idle keys", async () => {
    const queue = createKeyedQueue();
    await queue.run("p", () => Promise.resolve());
    await new Promise((r) => setTimeout(r, 0));
    expect(queue.size()).toBe(0);
  });
});
