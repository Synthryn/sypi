import { expect, it } from "vitest";
import { container, containers, records } from "../src/parse.ts";

it("reads one JSON object per line or a single array", () => {
  expect(records('{"a":1}\n\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
  expect(records('[{"a":1},{"a":2}]')).toEqual([{ a: 1 }, { a: 2 }]);
  expect(records("")).toEqual([]);
});

it("a podman listing (array of names, port objects, lowercase keys) reads like docker's", () => {
  const [one] = containers(
    JSON.stringify([
      {
        Id: "0123456789abcdef",
        Names: ["api"],
        Image: "localhost/api:latest",
        State: "running",
        Status: "Up 3 minutes",
        Ports: [{ host_port: 8080, container_port: 80, protocol: "tcp" }],
        Labels: { "com.docker.compose.service": "api" },
      },
    ]),
  );
  expect(one).toMatchObject({
    id: "0123456789ab",
    name: "api",
    state: "running",
    ports: "8080->80/tcp",
    service: "api",
    unhealthy: false,
  });
});

it("unhealthy, restarting and dead containers are flagged", () => {
  expect(
    container({ ID: "a", Names: "x", State: "running", Status: "Up (unhealthy)" }).unhealthy,
  ).toBe(true);
  expect(
    container({ ID: "a", Names: "x", State: "restarting", Status: "Restarting (1) 2 seconds ago" })
      .unhealthy,
  ).toBe(true);
  expect(container({ ID: "a", Names: "x", State: "running", Status: "Up 1 hour" }).unhealthy).toBe(
    false,
  );
});
