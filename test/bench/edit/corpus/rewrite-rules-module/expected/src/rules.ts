export interface Rules {
  maxDepth: number;
  allowEmpty: boolean;
  separator: string;
  trim: boolean;
}

export const rules: Rules = {
  maxDepth: 8,
  allowEmpty: true,
  separator: "\t",
  trim: true,
};
