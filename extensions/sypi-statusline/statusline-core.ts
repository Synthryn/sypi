import { statuslineCore } from "./index.ts";

export const activeProfile: typeof statuslineCore.activeProfile = (...args) =>
  statuslineCore.activeProfile(...args);
export const readExtConfig: typeof statuslineCore.readExtConfig = (...args) =>
  statuslineCore.readExtConfig(...args);
export const resolveProfile: typeof statuslineCore.resolveProfile = (...args) =>
  statuslineCore.resolveProfile(...args);
export const activityMessage: typeof statuslineCore.activityMessage = (...args) =>
  statuslineCore.activityMessage(...args);
export const activityPhrase: typeof statuslineCore.activityPhrase = (...args) =>
  statuslineCore.activityPhrase(...args);
export const boundTheme: typeof statuslineCore.boundTheme = (...args) =>
  statuslineCore.boundTheme(...args);
export const cacheHitPercent: typeof statuslineCore.cacheHitPercent = (...args) =>
  statuslineCore.cacheHitPercent(...args);
export const createSessionFold: typeof statuslineCore.createSessionFold = (...args) =>
  statuslineCore.createSessionFold(...args);
export const createTpsTracker: typeof statuslineCore.createTpsTracker = (...args) =>
  statuslineCore.createTpsTracker(...args);
export const clampLines: typeof statuslineCore.clampLines = (...args) =>
  statuslineCore.clampLines(...args);
export const visibleWidth: typeof statuslineCore.visibleWidth = (...args) =>
  statuslineCore.visibleWidth(...args);
export const contextFillLevel: typeof statuslineCore.contextFillLevel = (...args) =>
  statuslineCore.contextFillLevel(...args);
export const fillMeter: typeof statuslineCore.fillMeter = (...args) =>
  statuslineCore.fillMeter(...args);
export const openBoardCount: typeof statuslineCore.openBoardCount = (...args) =>
  statuslineCore.openBoardCount(...args);
export const sypiHome: typeof statuslineCore.sypiHome = (...args) =>
  statuslineCore.sypiHome(...args);
export const stateDir: typeof statuslineCore.stateDir = (...args) =>
  statuslineCore.stateDir(...args);
export const readJsonState: typeof statuslineCore.readJsonState = (...args) =>
  statuslineCore.readJsonState(...args);
export const writeJsonState: typeof statuslineCore.writeJsonState = (...args) =>
  statuslineCore.writeJsonState(...args);
export const rule: typeof statuslineCore.rule = (...args) => statuslineCore.rule(...args);
export const createSegmentBar: typeof statuslineCore.createSegmentBar = (...args) =>
  statuslineCore.createSegmentBar(...args);
export const toolActivityPhrase = (...args: Parameters<typeof statuslineCore.activityPhrase>) =>
  statuslineCore.activityPhrase(statuslineCore.declaredActivities, ...args);
