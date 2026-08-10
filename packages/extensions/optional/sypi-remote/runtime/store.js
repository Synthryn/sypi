import { join } from "node:path";
import {
  extensionStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
const DEFAULT_SETTINGS = {
  port: 7337,
  exposure: "tailnet",
  notifyCompletedTurns: true,
  approvalRules: [],
};
function statePath() {
  return join(extensionStateDir("remote"), "remote.json");
}
function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function string(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}
function parseDevice(value) {
  const row = object(value);
  const publicKey = object(row?.["publicKey"]);
  const id = string(row?.["id"]);
  const name = string(row?.["name"]);
  const createdAt = string(row?.["createdAt"]);
  const lastSeenAt = string(row?.["lastSeenAt"]);
  if (
    id === undefined ||
    name === undefined ||
    createdAt === undefined ||
    lastSeenAt === undefined
  ) {
    return undefined;
  }
  if (publicKey?.["kty"] !== "EC" || publicKey["crv"] !== "P-256") return undefined;
  return { id, name, publicKey: publicKey, createdAt, lastSeenAt };
}
function parseSubscription(value) {
  const row = object(value);
  const keys = object(row?.["keys"]);
  const deviceId = string(row?.["deviceId"]);
  const endpoint = string(row?.["endpoint"]);
  const auth = string(keys?.["auth"]);
  const p256dh = string(keys?.["p256dh"]);
  if (
    deviceId === undefined ||
    endpoint === undefined ||
    auth === undefined ||
    p256dh === undefined
  ) {
    return undefined;
  }
  const expiration = row?.["expirationTime"];
  const expirationTime = typeof expiration === "number" ? expiration : null;
  return { deviceId, endpoint, expirationTime, keys: { auth, p256dh } };
}
function parseRules(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = object(item);
    const id = string(row?.["id"]);
    const agent = string(row?.["agent"]);
    const contains = string(row?.["contains"]);
    const action = row?.["action"];
    return id !== undefined &&
      agent !== undefined &&
      contains !== undefined &&
      (action === "allow" || action === "deny")
      ? [{ id, agent, contains, action }]
      : [];
  });
}
export class RemoteStore {
  devices() {
    const value = readAtomicStateObject(statePath())?.["devices"];
    return Array.isArray(value) ? value.flatMap((item) => parseDevice(item) ?? []) : [];
  }
  saveDevice(device) {
    updateAtomicStateObject(statePath(), (current) => ({
      ...current,
      devices: [...this.devices().filter((row) => row.id !== device.id), device],
    }));
  }
  touchDevice(id, now) {
    const current = this.devices();
    if (!current.some((device) => device.id === id)) return;
    updateAtomicStateObject(statePath(), (state) => ({
      ...state,
      devices: current.map((device) =>
        device.id === id ? { ...device, lastSeenAt: now } : device,
      ),
    }));
  }
  revokeDevice(id) {
    updateAtomicStateObject(statePath(), (current) => ({
      ...current,
      devices: this.devices().filter((device) => device.id !== id),
      subscriptions: this.subscriptions().filter((subscription) => subscription.deviceId !== id),
    }));
  }
  subscriptions() {
    const value = readAtomicStateObject(statePath())?.["subscriptions"];
    return Array.isArray(value) ? value.flatMap((item) => parseSubscription(item) ?? []) : [];
  }
  saveSubscription(subscription) {
    updateAtomicStateObject(statePath(), (current) => ({
      ...current,
      subscriptions: [
        ...this.subscriptions().filter((row) => row.endpoint !== subscription.endpoint),
        subscription,
      ],
    }));
  }
  removeSubscription(endpoint) {
    updateAtomicStateObject(statePath(), (current) => ({
      ...current,
      subscriptions: this.subscriptions().filter((row) => row.endpoint !== endpoint),
    }));
  }
  vapidKeys() {
    const row = object(readAtomicStateObject(statePath())?.["vapid"]);
    const publicKey = string(row?.["publicKey"]);
    const privateKey = string(row?.["privateKey"]);
    return publicKey === undefined || privateKey === undefined
      ? undefined
      : { publicKey, privateKey };
  }
  saveVapidKeys(keys) {
    updateAtomicStateObject(statePath(), (current) => ({ ...current, vapid: keys }));
  }
  settings() {
    const row = object(readAtomicStateObject(statePath())?.["settings"]);
    const port = row?.["port"];
    const exposure = row?.["exposure"];
    const notifyCompletedTurns = row?.["notifyCompletedTurns"];
    return {
      port:
        typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65_535
          ? port
          : DEFAULT_SETTINGS.port,
      exposure:
        exposure === "local" || exposure === "tailnet" ? exposure : DEFAULT_SETTINGS.exposure,
      notifyCompletedTurns:
        typeof notifyCompletedTurns === "boolean"
          ? notifyCompletedTurns
          : DEFAULT_SETTINGS.notifyCompletedTurns,
      approvalRules: parseRules(row?.["approvalRules"]),
    };
  }
  saveSettings(settings) {
    updateAtomicStateObject(statePath(), (current) => ({ ...current, settings }));
  }
}
