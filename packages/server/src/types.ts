export const INSTANCE_STATUSES = ["starting", "online", "stopping", "stopped", "error"] as const;

export type InstanceStatus = (typeof INSTANCE_STATUSES)[number];

export interface MachineRecord {
  id: string;
  createdAt: string;
  lastSeenAt?: string;
  label?: string;
}

export interface RadiusRegistration {
  heartbeatIntervalMs: number;
  expiresInMs: number;
}

export interface InstanceRecord {
  id: string;
  status: InstanceStatus;
  cwd: string;
  createdAt: string;
  lastSeenAt?: string;
  label?: string;
  sessionId?: string;
  sessionFile?: string;
  radiusPiId?: string;
}
