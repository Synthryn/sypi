type ActionId = bigint;
type Generation = bigint;
type NodeId = bigint;
type Revision = bigint;

export type SceneCommand =
  | Readonly<{ readonly kind: "prevent-default" }>
  | Readonly<{ readonly kind: "focus"; readonly nodeId: NodeId }>
  | Readonly<{ readonly kind: "capture-pointer"; readonly nodeId: NodeId }>
  | Readonly<{ readonly kind: "release-pointer"; readonly nodeId: NodeId }>
  | Readonly<{
      readonly kind: "scroll";
      readonly nodeId: NodeId;
      readonly column: number;
      readonly row: number;
    }>;

export interface SemanticActionMessage {
  readonly sessionGeneration: Generation;
  readonly revision: Revision;
  readonly targetId: NodeId;
  readonly actionId: ActionId;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
}
