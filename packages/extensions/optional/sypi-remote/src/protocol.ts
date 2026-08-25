import { Type, type Static, type TSchema } from "typebox";
import { Check } from "typebox/value";

const PublicKeySchema = Type.Object(
  {
    kty: Type.Literal("EC"),
    crv: Type.Literal("P-256"),
    x: Type.String({ minLength: 1 }),
    y: Type.String({ minLength: 1 }),
    ext: Type.Optional(Type.Boolean()),
    key_ops: Type.Optional(Type.Array(Type.String())),
  },
  { additionalProperties: true },
);

export const PairRequestSchema = Type.Object(
  {
    ticket: Type.String({ minLength: 16 }),
    name: Type.String({ minLength: 1, maxLength: 64 }),
    publicKey: PublicKeySchema,
  },
  { additionalProperties: false },
);

export const MessageRequestSchema = Type.Object(
  {
    content: Type.String({ maxLength: 200_000 }),
    sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    attachments: Type.Optional(
      Type.Array(
        Type.Object({
          name: Type.String({ minLength: 1, maxLength: 255 }),
          mediaType: Type.String({ minLength: 1, maxLength: 128 }),
          data: Type.String({ maxLength: 1_500_000 }),
        }),
        { maxItems: 4 },
      ),
    ),
    deliverAs: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
    idempotencyKey: Type.String({ minLength: 12, maxLength: 128 }),
  },
  { additionalProperties: false },
);

export const SessionSwitchRequestSchema = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
    sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  },
  { additionalProperties: false },
);

/** Session controls mirrored from the host command surface. */
export const SessionCommandSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal("abort"),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("set_thinking_level"),
      level: Type.Union([
        Type.Literal("off"),
        Type.Literal("minimal"),
        Type.Literal("low"),
        Type.Literal("medium"),
        Type.Literal("high"),
        Type.Literal("xhigh"),
        Type.Literal("max"),
      ]),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("compact"),
      customInstructions: Type.Optional(Type.String({ maxLength: 20_000 })),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("get_commands"),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("get_state"),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("get_entries"),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("get_session_stats"),
      sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
]);

export type SessionCommand = Static<typeof SessionCommandSchema>;

/** Select an already configured host model for the currently bound session. */
export const ModelSelectionRequestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1, maxLength: 512 }),
    provider: Type.String({ minLength: 1, maxLength: 256 }),
    id: Type.String({ minLength: 1, maxLength: 512 }),
  },
  { additionalProperties: false },
);

export const FileWriteRequestSchema = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 2_000 }),
    content: Type.String({ maxLength: 1_048_576 }),
    expectedEtag: Type.Optional(Type.String()),
    acknowledgeSensitive: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const DecisionResponseSchema = Type.Object(
  {
    requestId: Type.String({ minLength: 1 }),
    value: Type.String({ maxLength: 20_000 }),
  },
  { additionalProperties: false },
);

export const PushSubscriptionSchema = Type.Object(
  {
    endpoint: Type.String({ minLength: 1 }),
    expirationTime: Type.Union([Type.Number(), Type.Null()]),
    keys: Type.Object({
      auth: Type.String({ minLength: 1 }),
      p256dh: Type.String({ minLength: 1 }),
    }),
  },
  { additionalProperties: false },
);

export const RemoteEventSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 1 }),
    timestamp: Type.String({ minLength: 1, maxLength: 128 }),
    type: Type.String({ minLength: 1, maxLength: 128 }),
    payload: Type.Unknown(),
  },
  { additionalProperties: false },
);

export type RemoteEventEnvelope = Static<typeof RemoteEventSchema>;

export const AgentCommandSchema = Type.Union([
  Type.Object({
    op: Type.Literal("spawn"),
    name: Type.String({ minLength: 1, maxLength: 128 }),
    task: Type.String({ minLength: 1, maxLength: 128_000 }),
    worktree: Type.Boolean(),
    ticket: Type.Optional(Type.String({ maxLength: 256 })),
  }),
  Type.Object({ op: Type.Literal("use"), name: Type.String({ minLength: 1, maxLength: 128 }) }),
  Type.Object({
    op: Type.Literal("send"),
    agentId: Type.String({ minLength: 1, maxLength: 256 }),
    text: Type.String({ maxLength: 128_000 }),
  }),
  Type.Object({
    op: Type.Literal("cancel"),
    agentId: Type.String({ minLength: 1, maxLength: 256 }),
  }),
  Type.Object({
    op: Type.Literal("rename"),
    agentId: Type.String({ minLength: 1, maxLength: 256 }),
    name: Type.String({ minLength: 1, maxLength: 128 }),
  }),
  Type.Object({
    op: Type.Literal("reorder"),
    agentId: Type.String({ minLength: 1, maxLength: 256 }),
    direction: Type.Union([Type.Literal(-1), Type.Literal(1)]),
  }),
  Type.Object({
    op: Type.Literal("merge"),
    agentId: Type.String({ minLength: 1, maxLength: 256 }),
  }),
  Type.Object({
    op: Type.Literal("prune"),
    agentId: Type.String({ minLength: 1, maxLength: 256 }),
  }),
]);

export const AgentCommandRequestSchema = Type.Intersect([
  AgentCommandSchema,
  Type.Object({ sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })) }),
]);

export const TerminalCommandSchema = Type.Union([
  Type.Object({
    op: Type.Literal("start"),
    columns: Type.Optional(Type.Integer({ minimum: 20, maximum: 400 })),
    rows: Type.Optional(Type.Integer({ minimum: 5, maximum: 200 })),
  }),
  Type.Object({
    op: Type.Literal("write"),
    id: Type.String(),
    text: Type.String({ maxLength: 64_000 }),
  }),
  Type.Object({
    op: Type.Literal("resize"),
    id: Type.String(),
    columns: Type.Integer({ minimum: 20, maximum: 400 }),
    rows: Type.Integer({ minimum: 5, maximum: 200 }),
  }),
  Type.Object({ op: Type.Literal("stop"), id: Type.String() }),
]);

export const SettingsSchema = Type.Object(
  {
    port: Type.Integer({ minimum: 1024, maximum: 65_535 }),
    exposure: Type.Union([Type.Literal("local"), Type.Literal("tailnet")]),
    notifyCompletedTurns: Type.Boolean(),
    approvalRules: Type.Array(
      Type.Object(
        {
          id: Type.String({ minLength: 1 }),
          agent: Type.String(),
          contains: Type.String({ minLength: 1 }),
          action: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

const TodoSessionSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 128 }),
    name: Type.String({ minLength: 1, maxLength: 200 }),
    sessionPath: Type.String({ minLength: 1, maxLength: 4_000 }),
  },
  { additionalProperties: false },
);

const TodoItemSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 128 }),
    text: Type.String({ minLength: 1, maxLength: 500 }),
    completed: Type.Boolean(),
    session: Type.Optional(TodoSessionSchema),
  },
  { additionalProperties: false },
);

export const TodoUpdateRequestSchema = Type.Object(
  {
    cwd: Type.String({ minLength: 1, maxLength: 4_000 }),
    todos: Type.Array(TodoItemSchema, { maxItems: 500 }),
  },
  { additionalProperties: false },
);

export function parseJson(body: Uint8Array): unknown {
  if (body.byteLength === 0) return {};
  return JSON.parse(Buffer.from(body).toString("utf8")) as unknown;
}

export function matches<T extends TSchema>(schema: T, value: unknown): value is Static<T> {
  return Check(schema, value);
}
