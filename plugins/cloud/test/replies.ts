/** What the fake clients answer: the start of the arguments, then the output, exit code and error text. */
export interface Reply {
  when: string;
  out?: unknown;
  code?: number;
  err?: string;
}
export type Replies = Partial<Record<"aws" | "gcloud" | "az", Reply[]>>;

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

export const REPLIES: Record<"aws" | "gcloud" | "az", Reply[]> = {
  aws: [
    {
      when: "sts get-caller-identity",
      out: { Account: "111122223333", Arn: "arn:aws:iam::111122223333:user/dev", UserId: "U" },
    },
    {
      when: "ec2 describe-instances",
      out: {
        Reservations: [
          {
            Instances: [
              {
                InstanceId: "i-0abc",
                InstanceType: "t3.small",
                State: { Name: "running" },
                Placement: { AvailabilityZone: "eu-west-1a" },
                PrivateIpAddress: "10.0.0.4",
                LaunchTime: ago(5),
                Tags: [{ Key: "Name", Value: "web-1" }],
              },
              {
                InstanceId: "i-0def",
                InstanceType: "t3.large",
                State: { Name: "stopped" },
                Placement: { AvailabilityZone: "eu-west-1b" },
              },
            ],
          },
        ],
      },
    },
    {
      when: "lambda list-functions",
      out: {
        Functions: [
          {
            FunctionName: "resize",
            Runtime: "nodejs22.x",
            MemorySize: 256,
            Timeout: 30,
            LastModified: "2026-01-02",
          },
        ],
      },
    },
    {
      when: "s3api list-buckets",
      out: { Buckets: [{ Name: "assets-bucket", CreationDate: "2025-05-05" }] },
    },
    {
      when: "rds describe-db-instances",
      out: {
        DBInstances: [
          {
            DBInstanceIdentifier: "orders",
            Engine: "postgres",
            EngineVersion: "16.2",
            DBInstanceClass: "db.t3.micro",
            DBInstanceStatus: "available",
            Endpoint: { Address: "orders.example.internal" },
          },
        ],
      },
    },
    {
      when: "logs tail /aws/lambda/resize",
      out: "2026-01-02T10:00:00 START\n2026-01-02T10:00:01 resized 3 images\n2026-01-02T10:00:02 END\n",
    },
    { when: "configure list-profiles", out: "default\nprod-main\n" },
    { when: "ec2 start-instances", out: { StartingInstances: [{ InstanceId: "i-0def" }] } },
  ],
  gcloud: [
    {
      when: "config list",
      out: {
        core: { account: "dev@example.com", project: "acme-dev" },
        compute: { region: "europe-west1" },
      },
    },
    {
      when: "compute instances list",
      out: [
        {
          name: "api-1",
          zone: "https://x/zones/europe-west1-b",
          machineType: "https://x/machineTypes/e2-small",
          status: "RUNNING",
          networkInterfaces: [{ networkIP: "10.1.0.2", accessConfigs: [{ natIP: "34.1.2.3" }] }],
        },
      ],
    },
    {
      when: "functions list",
      out: [
        {
          name: "projects/acme-dev/locations/europe-west1/functions/thumb",
          state: "ACTIVE",
          buildConfig: { runtime: "python312" },
          updateTime: "2026-02-02",
        },
      ],
    },
    {
      when: "storage buckets list",
      out: [{ name: "acme-assets", location: "EU", storage_class: "STANDARD" }],
    },
    {
      when: "sql instances list",
      out: [
        {
          name: "pg-main",
          databaseVersion: "POSTGRES_16",
          region: "europe-west1",
          settings: { tier: "db-f1-micro" },
          state: "RUNNABLE",
        },
      ],
    },
    {
      when: "logging read",
      out: [
        { timestamp: "2026-02-02T10:00:02Z", severity: "INFO", textPayload: "newest line" },
        {
          timestamp: "2026-02-02T10:00:01Z",
          severity: "ERROR",
          jsonPayload: { message: "thumbnail failed" },
        },
      ],
    },
    { when: "projects list", out: [{ projectId: "acme-dev" }, { projectId: "acme-prod" }] },
  ],
  az: [
    {
      when: "account show",
      out: {
        name: "Dev Subscription",
        id: "00000000-1111-2222-3333-444444444444",
        user: { name: "dev@example.com" },
      },
    },
    { when: "account list", out: [{ name: "Dev Subscription" }, { name: "Prod Subscription" }] },
    {
      when: "vm list",
      out: [
        {
          name: "vm-1",
          resourceGroup: "rg-dev",
          location: "westeurope",
          hardwareProfile: { vmSize: "Standard_B2s" },
          powerState: "VM running",
          privateIps: "10.2.0.4",
        },
      ],
    },
    {
      when: "functionapp list",
      out: [
        {
          name: "func-1",
          id: "/subscriptions/s/resourceGroups/rg-dev/providers/Microsoft.Web/sites/func-1",
          resourceGroup: "rg-dev",
          location: "westeurope",
          state: "Running",
          kind: "functionapp",
        },
      ],
    },
    {
      when: "storage account list",
      out: [
        {
          name: "stdev1",
          resourceGroup: "rg-dev",
          location: "westeurope",
          kind: "StorageV2",
          sku: { name: "Standard_LRS" },
        },
      ],
    },
    {
      when: "sql server list",
      out: [
        {
          name: "sql-dev",
          resourceGroup: "rg-dev",
          location: "westeurope",
          version: "12.0",
          state: "Ready",
        },
      ],
    },
    {
      when: "monitor activity-log list",
      out: [
        {
          eventTimestamp: "2026-03-03T10:00:00Z",
          level: "Informational",
          operationName: { localizedValue: "Restart Web App" },
          status: { localizedValue: "Succeeded" },
        },
      ],
    },
  ],
};
